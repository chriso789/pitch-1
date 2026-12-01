import { useEffectiveTenantId } from '@/hooks/useEffectiveTenantId';
import { deleteAutoDraftsForPipeline } from '@/lib/estimateAutoDraftCleanup';
// Force rebuild - clear HMR cache v2
import React, { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { type LeadGenerationType } from '@/lib/commission-calculator';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2, Save, FileText, Sparkles, Ruler, RotateCcw, Download, FileUp, Eye, Edit, X, CheckCircle, AlertCircle, MapPin, ArrowRight, Check, Plus, ChevronDown, ChevronRight, Trash2, Hammer } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ALL_TRADES, matchesTradeCategory } from '@/lib/trades';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useToast } from '@/hooks/use-toast';
import { seedBrandTemplates } from '@/lib/estimates/brandTemplateSeeder';
import { useMeasurementContext, evaluateFormula } from '@/hooks/useMeasurementContext';
import { SectionedLineItemsTable } from './SectionedLineItemsTable';
import { EstimateBreakdownCard } from './EstimateBreakdownCard';
import { EstimatePDFTemplate } from './EstimatePDFTemplate';
import { EstimatePDFDocument } from './EstimatePDFDocument';
import { PDFExportDialog } from './PDFExportDialog';
import { EstimatePreviewPanel } from './EstimatePreviewPanel';
// EstimateAddonsPanel removed from builder - controls live in EstimatePreviewPanel sidebar
import { type PDFComponentOptions, getDefaultOptions } from './PDFComponentOptions';
import { useQueryClient } from '@tanstack/react-query';
import { saveEstimatePdf } from '@/lib/estimates/estimatePdfSaver';
import { useEstimatePricing, type LineItem } from '@/hooks/useEstimatePricing';
import { TemplateCombobox, BLANK_TEMPLATE_ID } from './TemplateCombobox';
import { SupplierQuoteUploader } from './SupplierQuoteUploader';
// usePDFGeneration removed - now using useMultiPagePDFGeneration for all PDF operations
import { useMultiPagePDFGeneration } from '@/hooks/useMultiPagePDFGeneration';
import { UpdateTemplateDialog } from './UpdateTemplateDialog';
import {
  saveTradeEstimateSnapshot,
  readLatestTradeEstimateSnapshot,
  clearTradeEstimateSnapshots,
  tradeSnapshotHasContent,
} from '@/lib/tradeEstimateDraftSnapshot';

// Parsed measurements interface for inline import
interface ParsedMeasurements {
  provider: string;
  address?: string | null;
  total_area_sqft?: number | null;
  pitched_area_sqft?: number | null;
  facet_count?: number | null;
  predominant_pitch?: string | null;
  ridges_ft?: number | null;
  hips_ft?: number | null;
  valleys_ft?: number | null;
  rakes_ft?: number | null;
  eaves_ft?: number | null;
  drip_edge_ft?: number | null;
  waste_table?: Array<{
    waste_pct: number;
    area_sqft: number | null;
    squares: number | null;
  }> | null;
}

const supabaseClient = supabase as any;

const clampProfitPercent = (percent: number) => Math.round(Math.max(-100, Math.min(85, percent)) * 100) / 100;

const serializeStoredLineItem = (item: LineItem) => ({
  id: item.id,
  item_name: item.item_name,
  description: item.description,
  notes: item.notes,
  qty: item.qty,
  qty_original: item.qty_original,
  unit: item.unit,
  unit_cost: item.unit_cost,
  unit_cost_original: item.unit_cost_original,
  line_total: item.line_total,
  is_override: item.is_override,
  sort_order: item.sort_order,
  trade_type: item.trade_type,
  trade_label: item.trade_label,
  exclude_from_overhead: item.exclude_from_overhead,
  emphasize: item.emphasize,
});

// Keep the first copy of each line item id. Guards against the same template
// item being merged twice (e.g. from a recovered draft plus a trade section).
export const dedupeLineItemsById = <T extends { id: string }>(items: T[]): T[] => {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!item?.id) return true;
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
};

const buildStoredLineItems = (
  materialItems: LineItem[],
  laborItems: LineItem[],
  turnkeyItems: LineItem[],
  changeOrderItems: LineItem[],
) => ({
  materials: dedupeLineItemsById(materialItems).map(serializeStoredLineItem),
  labor: dedupeLineItemsById(laborItems).map(serializeStoredLineItem),
  turnkey: dedupeLineItemsById(turnkeyItems).map(serializeStoredLineItem),
  change_orders: dedupeLineItemsById(changeOrderItems).map(serializeStoredLineItem),
});

interface CompanyInfo {
  name: string;
  logo_url?: string | null;
  phone?: string | null;
  email?: string | null;
  address_street?: string | null;
  address_city?: string | null;
  address_state?: string | null;
  address_zip?: string | null;
  license_number?: string | null;
  established_year?: number | null;
  brand_story?: string | null;
  brand_mission?: string | null;
  brand_certifications?: string | null;
  brand_tagline?: string | null;
  brand_headline?: string | null;
  brand_stats?: { value: string; label: string }[] | null;
  brand_testimonial?: { quote: string; attribution: string } | null;
  brand_commitments?: { title: string; body: string; icon?: string }[] | null;
  brand_primary_color?: string | null;
  brand_accent_color?: string | null;
}

interface Template {
  id: string;
  name: string;
  roof_type?: string;
  template_category?: string;
}

// Use shared trade constants from lib/trades.ts
const AVAILABLE_TRADES = ALL_TRADES;

interface TradeSection {
  id: string;
  tradeType: string;
  templateId: string;
  label: string;
  isCollapsed: boolean;
}

interface TemplateLineItem {
  id: string;
  item_name: string;
  description: string;
  unit: string;
  unit_cost: number;
  qty_formula: string;
  item_type: string;
  sort_order: number;
}

/** Generate a human-readable description from template formula + computed qty */
function generateDynamicDescription(
  item: TemplateLineItem,
  computedQty: number
): string {
  if (item.description) return item.description;

  const formula = item.qty_formula || '';

  if (formula.includes('surface_squares')) {
    let desc = `Covers ${computedQty.toFixed(1)} squares of your roof area`;
    if (formula.includes('1.15')) desc += ', includes 15% extra for waste and cuts';
    else if (formula.includes('1.10')) desc += ', includes 10% extra for waste and cuts';
    return desc;
  }

  if (formula.includes('ridge')) {
    return `Protects the ${computedQty.toFixed(0)} linear feet along the peak of your roof where two slopes meet`;
  }

  if (formula.includes('valley')) {
    return `Waterproofs the ${computedQty.toFixed(0)} linear feet of valleys where two roof slopes channel rainwater`;
  }

  if (formula.includes('hip')) {
    return `Covers ${computedQty.toFixed(0)} linear feet along the angled edges where roof planes meet`;
  }

  if (formula.includes('rake')) {
    return `Finishes and seals ${computedQty.toFixed(0)} linear feet along the sloped edges of your roof`;
  }

  if (formula.includes('eave') || formula.includes('perimeter')) {
    return `Installed along ${computedQty.toFixed(0)} linear feet of your roof's outer edge to direct water into gutters`;
  }

  if (formula.includes('surface_area')) {
    return `Covers ${computedQty.toFixed(0)} square feet of roof surface area`;
  }

  return '';
}

interface TemplateCalculation {
  template_id: string;
  template_name: string;
  materials: number;
  labor: number;
  overhead: number;
  cost_pre_profit: number;
  sale_price: number;
  profit: number;
}

interface MultiTemplateSelectorProps {
  pipelineEntryId: string;
  onCalculationsUpdate?: (calculations: TemplateCalculation[]) => void;
  onEstimateCreated?: (estimateId: string) => void;
  onUnsavedChangesChange?: (hasChanges: boolean, estimateName?: string) => void;
  onSaveChanges?: () => Promise<void>;
  saveChangesRef?: React.MutableRefObject<(() => Promise<void>) | null>;
  clearEditingEstimateId?: string | null;
  previewEstimateRequestId?: string | null;
  onPreviewEstimateRequestHandled?: () => void;
  onCurrentEditingChange?: (estimateId: string | null) => void;
}

export const MultiTemplateSelector: React.FC<MultiTemplateSelectorProps> = ({
  pipelineEntryId,
  onCalculationsUpdate,
  onEstimateCreated,
  onUnsavedChangesChange,
  saveChangesRef,
  clearEditingEstimateId,
  previewEstimateRequestId,
  onPreviewEstimateRequestHandled,
  onCurrentEditingChange,
}) => {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingLineItems, setSavingLineItems] = useState(false);
  const [creating, setCreating] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [fetchingItems, setFetchingItems] = useState(false);
  const [showPDFTemplate, setShowPDFTemplate] = useState(false);
  const [pdfData, setPdfData] = useState<any>(null);
  const [existingEstimateId, setExistingEstimateId] = useState<string | null>(null);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  
  // Multi-trade state
  const [tradeSections, setTradeSections] = useState<TradeSection[]>([
    { id: crypto.randomUUID(), tradeType: 'roofing', templateId: '', label: 'Roofing', isCollapsed: false }
  ]);
  // Per-trade line items storage keyed by trade section ID
  const [tradeLineItems, setTradeLineItems] = useState<Record<string, LineItem[]>>({});
  const [companyInfo, setCompanyInfo] = useState<CompanyInfo | null>(null);
  const [companyLocations, setCompanyLocations] = useState<any[]>([]);
  const [finePrintContent, setFinePrintContent] = useState<string>('');
  const [warrantyTerms, setWarrantyTerms] = useState<string | undefined>(undefined);
  const [proposalTemplateStyle, setProposalTemplateStyle] = useState<string>('bold-editorial');
  const [customerInfo, setCustomerInfo] = useState<{ name: string; address: string; phone?: string; email?: string } | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);
  const [pdfOptions, setPdfOptions] = useState<PDFComponentOptions>(getDefaultOptions('customer'));
  const [showPreviewPanel, setShowPreviewPanel] = useState(false);
  const [showUpdateTemplateDialog, setShowUpdateTemplateDialog] = useState(false);
  const [editEstimateProcessed, setEditEstimateProcessed] = useState(false);
  const [pendingPreviewEstimateId, setPendingPreviewEstimateId] = useState<string | null>(null);
  const [editingEstimateNumber, setEditingEstimateNumber] = useState<string | null>(null);
  const [isEditingLoadedEstimate, setIsEditingLoadedEstimate] = useState(false);
  const [isCreatingNewEstimate, setIsCreatingNewEstimate] = useState(false);
  const [showDraftRecovered, setShowDraftRecovered] = useState(false);

  const [estimateDisplayName, setEstimateDisplayName] = useState<string>('');
  const [estimatePricingTier, setEstimatePricingTier] = useState<'good' | 'better' | 'best' | ''>('');

  // Persist the estimate name / pricing tier immediately for an already-saved
  // estimate, so renaming sticks even if the user never clicks "Save Changes".
  const persistEstimateNaming = async (
    nextName: string,
    nextTier: 'good' | 'better' | 'best' | ''
  ) => {
    if (!existingEstimateId) return;
    try {
      const displayName = nextName.trim() || null;
      const tier = nextTier || null;

      const { error } = await (supabase as any)
        .from('enhanced_estimates')
        .update({ display_name: displayName, pricing_tier: tier })
        .eq('id', existingEstimateId);
      if (error) throw error;

      if (editingEstimateNumber) {
        await (supabase as any)
          .from('documents')
          .update({
            estimate_display_name: displayName,
            estimate_pricing_tier: tier,
          })
          .eq('document_type', 'estimate')
          .ilike('filename', `${editingEstimateNumber}%`);
      }
    } catch (err: any) {
      console.error('Failed to save estimate name:', err);
      toast({
        title: 'Name not saved',
        description: err?.message || 'Could not save the estimate name',
        variant: 'destructive',
      });
    }
  };
  
  // User context for sharing
  const [currentTenantId, setCurrentTenantId] = useState<string | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  
   // Template attachments state (e.g., product flyers for metal roofs)
   const [templateAttachments, setTemplateAttachments] = useState<Array<{
     document_id: string;
     file_path: string;
     filename: string;
     attachment_order: number;
   }>>([]);
   
  // Add line item state
  const [isAddingItem, setIsAddingItem] = useState(false);
  const [newItemType, setNewItemType] = useState<'material' | 'labor' | 'turnkey' | 'change_order'>('material');
  const [activeAddTradeType, setActiveAddTradeType] = useState<string | null>(null);
  const [newItem, setNewItem] = useState({
    item_name: '',
    qty: 1,
    unit: 'ea',
    unit_cost: 0
  });
  
  // Inline import state (replaces dialog)
  const [isImporting, setIsImporting] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importUploading, setImportUploading] = useState(false);
  const [importAnalyzing, setImportAnalyzing] = useState(false);
  const [importParsedData, setImportParsedData] = useState<ParsedMeasurements | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  
  // Assigned rep rates state
  const [repRates, setRepRates] = useState<{
    overheadPercent: number;
    commissionPercent: number;
    commissionStructure: 'profit_split' | 'sales_percentage';
    repName: string;
  } | null>(null);
  
  const { toast } = useToast();
  const { context: measurementContext, summary: measurementSummary, loading: measurementLoading } = useMeasurementContext(pipelineEntryId);
  const { generateMultiPagePDF, downloadPDF: downloadMultiPagePDF, isGenerating: isGeneratingMultiPage } = useMultiPagePDFGeneration();
  const queryClient = useQueryClient();
  const pdfContainerRef = useRef<HTMLDivElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  // Load enabled trades for this company
  const [enabledTrades, setEnabledTrades] = useState<string[]>(ALL_TRADES.map(t => t.value));
  useEffect(() => {
    if (!currentTenantId) return;
    const loadEnabledTrades = async () => {
      const { data } = await supabase
        .from('app_settings')
        .select('setting_value')
        .eq('tenant_id', currentTenantId)
        .eq('setting_key', 'enabled_estimate_trades')
        .maybeSingle();
      if (data?.setting_value) {
        try {
          const parsed = JSON.parse(data.setting_value as string);
          if (Array.isArray(parsed) && parsed.length > 0) setEnabledTrades(parsed);
        } catch {}
      }
    };
    loadEnabledTrades();
  }, [currentTenantId]);

  // Use the pricing hook - pass rep rates as initial config when available
  const {
    lineItems,
    materialItems,
    laborItems,
    turnkeyItems,
    changeOrderItems,
    breakdown,
    config,
    isFixedPrice,
    fixedPrice,
    setLineItems,
    updateLineItem,
    setConfig,
    setFixedPrice,
    resetToOriginal,
  } = useEstimatePricing([], repRates ? {
    overheadPercent: repRates.overheadPercent,
    repCommissionPercent: repRates.commissionPercent,
    commissionStructure: repRates.commissionStructure,
  } : undefined);

  // Determine if template content should be displayed
  // Only show when actively editing/viewing a loaded estimate, or creating new with template selected
  const shouldShowTemplateContent = useMemo(() => {
    // Show content if any trade has a template selected
    const anyTradeHasTemplate = tradeSections.some(t => !!t.templateId);
    // Also show content when the user has manually added line items,
    // even without picking a template — otherwise the budget / overhead /
    // profit / save controls stay hidden on mobile ad-hoc estimates.
    const hasManualLineItems = lineItems.length > 0;
    return isEditingLoadedEstimate ||
           (isCreatingNewEstimate && (!!selectedTemplateId || anyTradeHasTemplate || hasManualLineItems)) ||
           existingEstimateId !== null ||
           hasManualLineItems;
  }, [isEditingLoadedEstimate, isCreatingNewEstimate, selectedTemplateId, existingEstimateId, tradeSections, lineItems.length]);

  // Track if there are unsaved changes (items with is_override flag)
  const hasUnsavedChanges = useMemo(() => {
    return existingEstimateId !== null && lineItems.some(item => item.is_override);
  }, [existingEstimateId, lineItems]);

  const hasSaveableEstimateContent = useMemo(() => {
    return Boolean(
      existingEstimateId ||
      isEditingLoadedEstimate ||
      selectedTemplateId ||
      tradeSections.some(t => !!t.templateId) ||
      lineItems.length > 0 ||
      breakdown.sellingPrice > 0
    );
  }, [existingEstimateId, isEditingLoadedEstimate, selectedTemplateId, tradeSections, lineItems.length, breakdown.sellingPrice]);

  // Get current estimate display name for the dialog
  const currentEstimateName = estimateDisplayName || editingEstimateNumber || 'current estimate';

  // Notify parent component when unsaved changes state changes
  useEffect(() => {
    onUnsavedChangesChange?.(hasUnsavedChanges, hasUnsavedChanges ? currentEstimateName : undefined);
  }, [hasUnsavedChanges, currentEstimateName, onUnsavedChangesChange]);

  // Notify parent when the currently-edited estimate id changes so the saved
  // estimates list can mark/scroll to the active row and avoid no-op navigations.
  useEffect(() => {
    onCurrentEditingChange?.(existingEstimateId);
  }, [existingEstimateId, onCurrentEditingChange]);

  // ---- Unsaved-work recovery (survives browser refresh / session timeout) ----
  const draftRestoreDoneRef = useRef(false);
  const isRestoringDraftRef = useRef(false);

  // Restore in-progress estimate work on mount
  useEffect(() => {
    if (!pipelineEntryId || draftRestoreDoneRef.current) return;
    if (searchParams.get('editEstimate')) return; // explicit edit flow wins
    draftRestoreDoneRef.current = true;

    const snapshot = readLatestTradeEstimateSnapshot(pipelineEntryId);
    if (!tradeSnapshotHasContent(snapshot)) return;

    isRestoringDraftRef.current = true;
    try {
      if (Array.isArray(snapshot!.tradeSections) && snapshot!.tradeSections.length > 0) {
        setTradeSections(snapshot!.tradeSections as any);
      }
      if (snapshot!.tradeLineItems && typeof snapshot!.tradeLineItems === 'object') {
        const restored: Record<string, LineItem[]> = {};
        for (const [k, v] of Object.entries(snapshot!.tradeLineItems as Record<string, LineItem[]>)) {
          restored[k] = Array.isArray(v) ? dedupeLineItemsById(v) : [];
        }
        setTradeLineItems(restored);
      }
      if (Array.isArray(snapshot!.lineItems) && snapshot!.lineItems.length > 0) {
        setLineItems(dedupeLineItemsById(snapshot!.lineItems as LineItem[]));
      }
      if (snapshot!.config) setConfig(snapshot!.config);
      if (typeof snapshot!.fixedPrice === 'number') setFixedPrice(snapshot!.fixedPrice);
      if (snapshot!.selectedTemplateId) setSelectedTemplateId(snapshot!.selectedTemplateId);
      if (snapshot!.estimateDisplayName) setEstimateDisplayName(snapshot!.estimateDisplayName);
      if (snapshot!.estimatePricingTier) {
        setEstimatePricingTier(snapshot!.estimatePricingTier as any);
      }
      if (snapshot!.existingEstimateId) {
        setExistingEstimateId(snapshot!.existingEstimateId);
      } else {
        setIsCreatingNewEstimate(true);
      }
      setShowDraftRecovered(true);
      toast({
        title: 'Draft Recovered',
        description: 'We restored the estimate you were building before the page reloaded.',
      });
    } finally {
      setTimeout(() => {
        isRestoringDraftRef.current = false;
      }, 800);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipelineEntryId]);

  // Keep a local copy of every change
  useEffect(() => {
    if (!pipelineEntryId || isRestoringDraftRef.current) return;
    if (!draftRestoreDoneRef.current) return;
    const hasContent =
      lineItems.length > 0 ||
      !!selectedTemplateId ||
      tradeSections.some((t) => !!t.templateId);
    if (!hasContent) return;
    saveTradeEstimateSnapshot(pipelineEntryId, {
      tradeSections,
      tradeLineItems,
      lineItems,
      config,
      fixedPrice: fixedPrice ?? null,
      selectedTemplateId,
      estimateDisplayName,
      estimatePricingTier,
      existingEstimateId,
    });
  }, [
    pipelineEntryId,
    tradeSections,
    tradeLineItems,
    lineItems,
    config,
    fixedPrice,
    selectedTemplateId,
    estimateDisplayName,
    estimatePricingTier,
    existingEstimateId,
  ]);

  // Flush on tab close / background so a timeout never loses work
  useEffect(() => {
    const flush = () => {
      if (!pipelineEntryId) return;
      const hasContent =
        lineItems.length > 0 ||
        !!selectedTemplateId ||
        tradeSections.some((t) => !!t.templateId);
      if (!hasContent) return;
      saveTradeEstimateSnapshot(pipelineEntryId, {
        tradeSections,
        tradeLineItems,
        lineItems,
        config,
        fixedPrice: fixedPrice ?? null,
        selectedTemplateId,
        estimateDisplayName,
        estimatePricingTier,
        existingEstimateId,
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    pipelineEntryId,
    tradeSections,
    tradeLineItems,
    lineItems,
    config,
    fixedPrice,
    selectedTemplateId,
    estimateDisplayName,
    estimatePricingTier,
    existingEstimateId,
  ]);

  // Expose save function to parent via ref
  useEffect(() => {
    if (saveChangesRef) {
      saveChangesRef.current = handleSaveLineItemChangesForRef;
    }
    return () => {
      if (saveChangesRef) {
        saveChangesRef.current = null;
      }
    };
  }, [saveChangesRef, existingEstimateId, lineItems, breakdown, config]);

  // Save function that can be called from parent (doesn't exit edit mode)
  const handleSaveLineItemChangesForRef = async () => {
    if (!existingEstimateId || lineItems.length === 0) return;
    
    setSavingLineItems(true);
    try {
      const lineItemsJson = buildStoredLineItems(materialItems, laborItems, turnkeyItems, changeOrderItems);

      const { error } = await supabase.functions.invoke('update-estimate-line-items', {
        body: {
          estimate_id: existingEstimateId,
          line_items: lineItemsJson,
          selling_price: breakdown.sellingPrice,
          pricing_config: config,
          display_name: estimateDisplayName,
          pricing_tier: estimatePricingTier
        }
      });

      if (error) throw error;

      toast({
        title: 'Changes Saved',
        description: 'Estimate updated successfully'
      });

      // Reset override flags since changes are now saved
      const resetItems = lineItems.map(item => ({
        ...item,
        is_override: false,
        qty_original: item.qty,
        unit_cost_original: item.unit_cost
      }));
      setLineItems(resetItems);

      // Invalidate queries to refresh the data
      queryClient.invalidateQueries({ queryKey: ['saved-estimates', pipelineEntryId] });
    } catch (error) {
      console.error('Error saving line item changes:', error);
      toast({
        title: 'Error',
        description: 'Failed to save changes',
        variant: 'destructive'
      });
      throw error; // Re-throw so caller knows save failed
    } finally {
      setSavingLineItems(false);
    }
  };

  // Fetch assigned rep's rates from the pipeline entry (lead-type aware)
  const fetchAssignedRepRates = useCallback(async () => {
    if (!pipelineEntryId) return;
    try {
      const { data, error } = await supabaseClient
        .from('pipeline_entries')
        .select(`
          assigned_to,
          lead_generation_type,
          profiles!pipeline_entries_assigned_to_fkey(
            first_name,
            last_name,
            overhead_rate,
            personal_overhead_rate,
            commission_rate,
            commission_structure
          )
        `)
        .eq('id', pipelineEntryId)
        .single();

      if (error) {
        console.error('Error fetching assigned rep rates:', error);
        return;
      }

      const profile = data?.profiles as any;
      if (profile) {
        // Apply overhead hierarchy: personal_overhead_rate > 0 takes priority over overhead_rate
        const personalOverhead = profile.personal_overhead_rate ?? 0;
        const baseOverhead = profile.overhead_rate ?? 10;
        const effectiveOverheadPercent = personalOverhead > 0 ? personalOverhead : baseOverhead;

        const isContractType = profile.commission_structure === 'percentage_contract_price';
        const commissionPercent = profile.commission_rate ?? 50;

        // Company generated leads carry a company lead fee (tenant setting) that is
        // charged to the project as an additional overhead cost.
        const leadGenerationType = (data?.lead_generation_type as LeadGenerationType | null) ?? null;
        let companyLeadFeePercent = 0;
        if (leadGenerationType === 'company_generated') {
          const { data: entryTenant } = await supabaseClient
            .from('pipeline_entries')
            .select('tenant_id')
            .eq('id', pipelineEntryId)
            .maybeSingle();
          if (entryTenant?.tenant_id) {
            const { data: tenantRow } = await supabaseClient
              .from('tenants')
              .select('company_lead_fee_rate')
              .eq('id', entryTenant.tenant_id)
              .maybeSingle();
            companyLeadFeePercent = Number((tenantRow as any)?.company_lead_fee_rate ?? 0) || 0;
          }
        }

        const rates = {
          overheadPercent: effectiveOverheadPercent + companyLeadFeePercent,
          commissionPercent,
          commissionStructure: (profile.commission_structure === 'sales_percentage' || isContractType) ? 'sales_percentage' : 'profit_split' as 'profit_split' | 'sales_percentage',
          repName: `${profile.first_name || ''} ${profile.last_name || ''}`.trim() || 'Rep'
        };
        setRepRates(rates);

        // Apply rep's rates to pricing config
        setConfig({
          overheadPercent: rates.overheadPercent,
          repCommissionPercent: rates.commissionPercent,
          commissionStructure: rates.commissionStructure,
        });
      }
    } catch (err) {
      console.error('Error fetching assigned rep rates:', err);
    }
  }, [pipelineEntryId, setConfig]);

  useEffect(() => {
    fetchAssignedRepRates();
  }, [fetchAssignedRepRates, existingEstimateId]);

  // Live-refresh commission when the lead type / assigned rep changes on the pipeline entry
  useEffect(() => {
    if (!pipelineEntryId) return;
    const channel = supabase
      .channel(`estimate-rep-rates-${pipelineEntryId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'pipeline_entries', filter: `id=eq.${pipelineEntryId}` },
        () => { fetchAssignedRepRates(); }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [pipelineEntryId, fetchAssignedRepRates]);

  const effectiveTenantId = useEffectiveTenantId();
  const effectiveTenantIdRef = useRef<string | null>(effectiveTenantId);
  effectiveTenantIdRef.current = effectiveTenantId;

  useEffect(() => {
    fetchTemplates();
    loadSelectedTemplate();
    fetchCompanyAndEstimateSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveTenantId]);

  // Ref to remember that a share/preview was requested via URL and should
  // open the Preview panel as soon as the estimate finishes loading.
  const pendingShowPreviewRef = React.useRef(false);

  // Handle editEstimate + showPreview URL parameters atomically to avoid a
  // race where two effects fight over `searchParams` updates and the
  // preview dialog opens then immediately closes.
  useEffect(() => {
    const editEstimateId = searchParams.get('editEstimate');
    const showPreview = searchParams.get('showPreview');

    if (!editEstimateId && showPreview !== 'true') return;

    // Capture intent BEFORE mutating the URL so the post-load effect knows
    // to open the preview panel even after the param is cleared.
    if (showPreview === 'true') {
      pendingShowPreviewRef.current = true;
    }

    if (editEstimateId && editEstimateId !== existingEstimateId) {
      // Reset previous editing state before loading new estimate
      setEditEstimateProcessed(true);
      setLineItems([]);
      setFixedPrice(null);
      setEstimateDisplayName('');
      setEstimatePricingTier(null);
      setTradeSections([]);
      setTradeLineItems({});

      loadEstimateForEditing(editEstimateId);
    } else if (showPreview === 'true' && existingEstimateId) {
      // No load needed (already editing this estimate) — open immediately.
      setShowPreviewPanel(true);
      pendingShowPreviewRef.current = false;
    }

    // Clear both URL params in a single update.
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      next.delete('editEstimate');
      next.delete('showPreview');
      return next;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, existingEstimateId]);

  // Once the requested estimate finishes loading, honor a pending preview
  // request from the URL by opening the Preview panel.
  useEffect(() => {
    if (pendingShowPreviewRef.current && existingEstimateId) {
      pendingShowPreviewRef.current = false;
      setShowPreviewPanel(true);
    }
  }, [existingEstimateId]);

  // Open the preview directly from the saved-estimates list without navigating.
  // Navigation was remounting the lead page/auth shell and made the preview appear
  // to close immediately after clicking the share/preview icon.
  useEffect(() => {
    if (!previewEstimateRequestId) return;

    if (previewEstimateRequestId === existingEstimateId) {
      setShowPreviewPanel(true);
      onPreviewEstimateRequestHandled?.();
      return;
    }

    setPendingPreviewEstimateId(previewEstimateRequestId);
    setEditEstimateProcessed(true);
    setLineItems([]);
    setFixedPrice(null);
    setEstimateDisplayName('');
    setEstimatePricingTier(null);
    setTradeSections([]);
    setTradeLineItems({});
    loadEstimateForEditing(previewEstimateRequestId);
    onPreviewEstimateRequestHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewEstimateRequestId]);

  useEffect(() => {
    if (pendingPreviewEstimateId && existingEstimateId === pendingPreviewEstimateId) {
      setPendingPreviewEstimateId(null);
      setShowPreviewPanel(true);
    }
  }, [pendingPreviewEstimateId, existingEstimateId]);

  // Clear editing state when a deleted estimate ID matches what we're editing
  useEffect(() => {
    if (clearEditingEstimateId && clearEditingEstimateId === existingEstimateId) {
      setExistingEstimateId(null);
      setEditingEstimateNumber(null);
      setIsEditingLoadedEstimate(false);
      setEstimateDisplayName('');
      setLineItems([]);
      resetToOriginal();
      // Clear editEstimate from URL using React Router
      setSearchParams(prev => {
        const next = new URLSearchParams(prev);
        next.delete('editEstimate');
        return next;
      }, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearEditingEstimateId]);

  // Merge all per-trade line items into the unified lineItems array
  useEffect(() => {
    // Skip merging when editing a loaded estimate (items come from DB)
    if (isEditingLoadedEstimate && Object.keys(tradeLineItems).length === 0) return;
    const mergedTradeItems = Object.values(tradeLineItems).flat();
    const standaloneItems = lineItems.filter(item => item.item_type === 'change_order');
    const merged = dedupeLineItemsById([...mergedTradeItems, ...standaloneItems]);
    if (merged.length > 0 || lineItems.length > 0) {
      setLineItems(merged);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradeLineItems, isEditingLoadedEstimate]);

  // Users must explicitly select a template from the dropdown to see content.
  // This keeps the template area blank until user action.
  // The loadEstimateForEditing function below can still be called explicitly
  // when editing a specific estimate (e.g., from URL params or "Edit" button).

  // Load an existing estimate for editing
  const loadEstimateForEditing = async (estimateId: string) => {
    setLoading(true);
    try {
      // Fetch the estimate from enhanced_estimates
      const { data: estimate, error } = await supabaseClient
        .from('enhanced_estimates')
        .select('*')
        .eq('id', estimateId)
        .single();

      if (error || !estimate) {
        console.error('[loadEstimateForEditing] Failed to load estimate:', estimateId, 'error:', error, 'data:', estimate);
        toast({
          title: 'Error',
          description: `Could not load estimate for editing: ${error?.message || 'not found'}`,
          variant: 'destructive'
        });
        return;
      }

      // Set the template ID from the estimate and fetch its attachments
      if (estimate.template_id) {
        setSelectedTemplateId(estimate.template_id);
        // FIX: Also fetch template attachments for the loaded template
        fetchTemplateAttachments(estimate.template_id);
      }

      // Set the existing estimate ID to enable save/update mode
      setExistingEstimateId(estimateId);
      setEditingEstimateNumber(estimate.estimate_number);
      // setIsEditingLoadedEstimate is set AFTER trade restoration below

      // Load line items from the estimate
      const lineItemsData = estimate.line_items as any;
      if (lineItemsData) {
        const materials = lineItemsData.materials || [];
        const labor = lineItemsData.labor || [];
        const turnkey = lineItemsData.turnkey || [];
        const changeOrders = lineItemsData.change_orders || lineItemsData.changeOrders || [];
        
        const allItems: LineItem[] = dedupeLineItemsById([
          ...materials.map((item: any) => ({
            ...item,
            item_type: 'material' as const,
          })),
          ...labor.map((item: any) => ({
            ...item,
            item_type: 'labor' as const,
          })),
          ...turnkey.map((item: any) => ({
            ...item,
            item_type: 'turnkey' as const,
          })),
          ...changeOrders.map((item: any) => ({
            ...item,
            item_type: 'change_order' as const,
          })),
        ]);

        if (allItems.length > 0) {
          setLineItems(allItems);

          // Restore tradeSections from saved trade data
          const tradeTypesInEstimate = new Map<string, string>();
          allItems.forEach(item => {
            if (item.trade_type && !tradeTypesInEstimate.has(item.trade_type)) {
              tradeTypesInEstimate.set(item.trade_type, item.trade_label || item.trade_type);
            }
          });

          // Always seed tradeSections + tradeLineItems from loaded items so that
          // a subsequent "Add Trade" click merges (instead of overwriting) the
          // original items. Default single-trade estimates with no trade_type
          // get bucketed under "roofing" (the historic default).
          if (tradeTypesInEstimate.size === 0) {
            tradeTypesInEstimate.set('roofing', 'Roofing');
          }
          const restoredSections: TradeSection[] = Array.from(tradeTypesInEstimate.entries()).map(([type, label]) => ({
            id: crypto.randomUUID(),
            tradeType: type,
            templateId: estimate.template_id || '',
            label,
            isCollapsed: false,
          }));
          setTradeSections(restoredSections);

          const newTradeLineItems: Record<string, LineItem[]> = {};
          restoredSections.forEach(section => {
            const itemsForSection = allItems.filter(
              i => i.item_type !== 'change_order' && (i.trade_type || 'roofing') === section.tradeType
            );
            newTradeLineItems[section.id] = itemsForSection.map(i => ({
              ...i,
              trade_type: i.trade_type || section.tradeType,
              trade_label: i.trade_label || section.label,
            }));
          });
          setTradeLineItems(newTradeLineItems);
        }
      }

      // Mark as editing AFTER trade state is set so merge effect can process tradeLineItems once
      setIsEditingLoadedEstimate(true);

      // Set pricing config from the estimate - use target margin from calculation_metadata, not realized profit
      const calcMetadata = estimate.calculation_metadata as any;
      const targetMargin = calcMetadata?.pricing_config?.profitMarginPercent 
        ?? estimate.actual_profit_percent 
        ?? 30;
      setConfig({
        overheadPercent: estimate.overhead_percent || 15,
        profitMarginPercent: targetMargin,
        salesTaxEnabled: (estimate.sales_tax_rate || 0) > 0,
        salesTaxRate: estimate.sales_tax_rate || 0,
      });

      // Handle fixed price - explicitly clear if not fixed price.
      // `selling_price` is the canonical, most-recently-updated total (the
      // financial profit bar writes to it directly). `fixed_selling_price` can
      // drift behind it, so prefer `selling_price` whenever it's present and
      // non-zero. Fall back to `fixed_selling_price` only when selling_price
      // is missing.
      if (estimate.selling_price && estimate.selling_price > 0) {
        setFixedPrice(estimate.selling_price);
      } else if (estimate.is_fixed_price && estimate.fixed_selling_price) {
        setFixedPrice(estimate.fixed_selling_price);
      } else {
        setFixedPrice(null);
      }

      // Load display name and pricing tier from the estimate
      if (estimate.display_name) {
        setEstimateDisplayName(estimate.display_name);
      }
      if (estimate.pricing_tier) {
        setEstimatePricingTier(estimate.pricing_tier);
      }

      toast({
        title: 'Estimate Loaded',
        description: `${estimate.estimate_number} is ready for editing`
      });

    } catch (err) {
      console.error('Error loading estimate for editing:', err);
      toast({
        title: 'Error',
        description: 'Failed to load estimate',
        variant: 'destructive'
      });
    } finally {
      setLoading(false);
    }
  };

  // Cancel edit mode
  const handleCancelEdit = () => {
    // Immediately clear URL parameter to prevent re-trigger
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      next.delete('editEstimate');
      return next;
    }, { replace: true });
    
    // Reset all editing states
    setExistingEstimateId(null);
    setEditingEstimateNumber(null);
    setEditEstimateProcessed(false);
    setIsEditingLoadedEstimate(false);
    setSelectedTemplateId('');
    setLineItems([]);
    setPdfOptions(getDefaultOptions('customer'));
    
    // Reset pricing config to defaults
    setConfig({
      overheadPercent: 15,
      profitMarginPercent: 30,
      repCommissionPercent: 5,
    });
    
    toast({
      title: 'Edit Mode Cancelled',
      description: 'All changes discarded. Ready to create a new estimate.'
    });
  };

  const handleDiscardDraft = () => {
    if (!pipelineEntryId) return;
    clearTradeEstimateSnapshots(pipelineEntryId);
    setSelectedTemplateId('');
    setLineItems([]);
    setTradeSections([]);
    setTradeLineItems({});
    setFixedPrice(null);
    setExistingEstimateId(null);
    setIsCreatingNewEstimate(false);
    setEstimateDisplayName('');
    setEstimatePricingTier('good');
    setConfig({
      overheadPercent: 15,
      profitMarginPercent: 30,
      repCommissionPercent: 5,
    });
    setShowDraftRecovered(false);
    toast({
      title: 'Draft Discarded',
      description: 'The recovered draft has been cleared. You can start fresh.',
    });
  };
  
  // Delete a line item from the estimate
  const handleDeleteLineItem = (itemId: string) => {
    // Remove from flat lineItems
    setLineItems(lineItems.filter(item => item.id !== itemId));
    // Also remove from tradeLineItems so the merge effect doesn't restore it
    setTradeLineItems(prev => {
      const next = { ...prev };
      for (const key of Object.keys(next)) {
        next[key] = next[key].filter(item => item.id !== itemId);
      }
      return next;
    });
    toast({
      title: 'Item Removed',
      description: 'Line item deleted from estimate'
    });
  };

  // Handle adding a new line item
  const handleAddLineItem = (type: 'material' | 'labor' | 'turnkey' | 'change_order') => {
    setNewItemType(type);
    setActiveAddTradeType(null);
    setNewItem({ item_name: '', qty: 1, unit: 'ea', unit_cost: 0 });
    setIsAddingItem(true);
  };

  // Handle adding a line item for a specific trade (multi-trade mode)
  const handleAddTradeLineItem = (tradeType: string, type: 'material' | 'labor' | 'turnkey') => {
    setNewItemType(type);
    setActiveAddTradeType(tradeType);
    setNewItem({ item_name: '', qty: 1, unit: 'ea', unit_cost: 0 });
    setIsAddingItem(true);
  };

  // Save the new line item
  const handleSaveNewItem = () => {
    if (!newItem.item_name.trim()) {
      toast({
        title: 'Error',
        description: 'Item name is required',
        variant: 'destructive'
      });
      return;
    }

    // Calculate max sort_order for items of the same type to add at bottom
    const sameTypeItems = lineItems.filter(item => item.item_type === newItemType);
    const maxSortOrder = sameTypeItems.reduce(
      (max, item) => Math.max(max, item.sort_order || 0),
      0
    );

    // Use activeAddTradeType if set (per-trade add), otherwise fall back to first trade with template
    const targetTradeSection = activeAddTradeType
      ? tradeSections.find(t => t.tradeType === activeAddTradeType)
      : (tradeSections.find(t => !!t.templateId) || tradeSections[0]);
    const tradeType = targetTradeSection?.tradeType || 'roofing';
    const tradeLabel = targetTradeSection?.label || 'Roofing';

    const item: LineItem = {
      id: crypto.randomUUID(),
      item_name: newItem.item_name,
      qty: newItem.qty,
      unit: newItem.unit,
      unit_cost: newItem.unit_cost,
      line_total: newItem.qty * newItem.unit_cost,
      item_type: newItemType,
      is_override: false,
      sort_order: maxSortOrder + 1,
      trade_type: tradeType,
      trade_label: tradeLabel,
    };
    
    // Change order items go directly to lineItems (not trade buckets)
    if (newItemType === 'change_order') {
      setLineItems([...lineItems, item]);
    } else if (targetTradeSection) {
      setTradeLineItems(prev => ({
        ...prev,
        [targetTradeSection.id]: [...(prev[targetTradeSection.id] || []), item]
      }));
    } else {
      setLineItems([...lineItems, item]);
    }
    setNewItem({ item_name: '', qty: 1, unit: 'ea', unit_cost: 0 });
    setIsAddingItem(false);
    setActiveAddTradeType(null);
    toast({
      title: 'Item Added',
      description: `${newItem.item_name} added to ${newItemType}`
    });
  };

  // Cancel adding a new item
  const handleCancelAddItem = () => {
    setIsAddingItem(false);
    setActiveAddTradeType(null);
    setNewItem({ item_name: '', qty: 1, unit: 'ea', unit_cost: 0 });
  };

  // Fetch company info and estimate settings
  const fetchCompanyAndEstimateSettings = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      // Store user ID for sharing
      setCurrentUserId(user.id);

      const { data: profile } = await supabaseClient
        .from('profiles')
        .select('tenant_id, active_tenant_id')
        .eq('id', user.id)
        .single();

      const tenantId = profile?.active_tenant_id || profile?.tenant_id;
      if (!tenantId) return;

      // Store tenant ID for sharing
      setCurrentTenantId(tenantId);

      // Fetch tenant info for company branding
      const { data: tenant } = await supabaseClient
        .from('tenants')
        .select('name, logo_url, phone, email, address_street, address_city, address_state, address_zip, license_number, warranty_terms, established_year, brand_story, brand_mission, brand_certifications, brand_tagline, brand_headline, brand_stats, brand_testimonial, brand_commitments, brand_primary_color, brand_accent_color, proposal_template_style')
        .eq('id', tenantId)
        .single();

      if (tenant) {
        const { warranty_terms, proposal_template_style, ...companyData } = tenant;
        setCompanyInfo(companyData as CompanyInfo);
        if (warranty_terms) setWarrantyTerms(warranty_terms);
        setProposalTemplateStyle(proposal_template_style || 'bold-editorial');
      }

      // Fetch all company locations
      const { data: locations } = await supabaseClient
        .from('locations')
        .select('id, name, address_street, address_city, address_state, address_zip, phone, email, is_primary, logo_url')
        .eq('tenant_id', tenantId)
        .eq('is_active', true)
        .order('is_primary', { ascending: false });

      if (locations && locations.length > 0) {
        setCompanyLocations(locations);
      }

      // Fetch estimate settings for fine print and sales tax
      const { data: settings } = await supabaseClient
        .from('tenant_estimate_settings')
        .select('fine_print_content, default_include_fine_print, sales_tax_enabled, sales_tax_rate')
        .eq('tenant_id', tenantId)
        .maybeSingle();

      if (settings?.fine_print_content) {
        setFinePrintContent(settings.fine_print_content);
      }
      
      // Apply sales tax settings to pricing config
      if (settings) {
        setConfig({
          salesTaxEnabled: settings.sales_tax_enabled ?? false,
          salesTaxRate: settings.sales_tax_rate ?? 0,
        });
      }

      // Fetch customer info from pipeline entry
      const { data: pipelineEntry } = await supabaseClient
        .from('pipeline_entries')
        .select('contact_id, contacts(first_name, last_name, email, phone, address_street, address_city, address_state, address_zip)')
        .eq('id', pipelineEntryId)
        .single();

      if (pipelineEntry?.contact_id) {
        setContactId(pipelineEntry.contact_id);
      }

      if (pipelineEntry?.contacts) {
        const c = pipelineEntry.contacts;
        const name = `${c.first_name || ''} ${c.last_name || ''}`.trim();
        const addressParts = [
          c.address_street,
          [c.address_city, c.address_state].filter(Boolean).join(', '),
          c.address_zip
        ].filter(Boolean);
        setCustomerInfo({
          name,
          address: addressParts.join(' • '),
          phone: c.phone,
          email: c.email,
        });
      }
    } catch (error) {
      console.error('Error fetching company/estimate settings:', error);
    }
  };

  // Calculate line items when template or measurement context changes
  useEffect(() => {
    // IMPORTANT: Don't auto-recalculate when editing a loaded estimate
    // The loaded line items should be preserved as the source of truth
    if (isEditingLoadedEstimate) {
      return;
    }
    
    // CRITICAL: Wait for measurement context to finish loading before calculating
    // This prevents formulas from evaluating to 0 when context is still null
    if (measurementLoading) {
      console.log('📐 Waiting for measurement context to load...');
      return;
    }
    
    if (selectedTemplateId === BLANK_TEMPLATE_ID) {
      // Blank template: empty line items, user adds their own
      setLineItems([]);
      return;
    }
    if (selectedTemplateId) {
      console.log('📐 Evaluating formulas with context:', measurementContext);
      fetchLineItems(selectedTemplateId);
    } else {
      setLineItems([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTemplateId, measurementContext, isEditingLoadedEstimate, measurementLoading]);

  // Update parent with calculations when breakdown changes
  useEffect(() => {
    if (selectedTemplateId && lineItems.length > 0) {
      const template = templates.find(t => t.id === selectedTemplateId);
      if (template && onCalculationsUpdate) {
        const calc: TemplateCalculation = {
          template_id: selectedTemplateId,
          template_name: template.name,
          materials: breakdown.materialsTotal,
          labor: breakdown.laborTotal,
          overhead: breakdown.overheadAmount,
          cost_pre_profit: breakdown.totalCost,
          sale_price: breakdown.sellingPrice,
          profit: breakdown.profitAmount,
        };
        onCalculationsUpdate([calc]);
      }
    } else if (onCalculationsUpdate) {
      onCalculationsUpdate([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [breakdown, selectedTemplateId, lineItems.length]);

  const fetchLineItems = async (templateId: string) => {
    setFetchingItems(true);
    try {
      let { data, error } = await supabaseClient
        .from('estimate_calc_template_items')
        .select('id, item_name, description, unit, unit_cost, qty_formula, item_type, sort_order')
        .eq('calc_template_id', templateId)
        .eq('active', true)
        .order('item_type', { ascending: false }) // material first, then labor
        .order('sort_order');

      if (error) throw error;
      
      // Auto-repair: if template has 0 items, copy from a same-named template that has items
      if (!data || data.length === 0) {
        console.log('[TEMPLATE_REPAIR] Template has 0 items, looking for reference template...');
        const { data: thisTemplate } = await supabaseClient
          .from('estimate_calculation_templates')
          .select('name')
          .eq('id', templateId)
          .single();
        
        if (thisTemplate?.name) {
          // Find another template with the same name that has items
          const { data: referenceTemplates } = await supabaseClient
            .from('estimate_calculation_templates')
            .select('id')
            .eq('name', thisTemplate.name)
            .neq('id', templateId);
          
          for (const ref of (referenceTemplates || [])) {
            const { data: refItems } = await supabaseClient
              .from('estimate_calc_template_items')
              .select('item_name, description, unit, unit_cost, qty_formula, item_type, sort_order, active')
              .eq('calc_template_id', ref.id)
              .eq('active', true)
              .order('sort_order');
            
            if (refItems && refItems.length > 0) {
              console.log(`[TEMPLATE_REPAIR] Copying ${refItems.length} items from reference template ${ref.id}`);
              // Copy items to the empty template
              const itemsToInsert = refItems.map((item: any) => ({
                ...item,
                calc_template_id: templateId,
              }));
              const { data: inserted, error: insertErr } = await supabaseClient
                .from('estimate_calc_template_items')
                .insert(itemsToInsert)
                .select('id, item_name, description, unit, unit_cost, qty_formula, item_type, sort_order');
              
              if (!insertErr && inserted) {
                data = inserted;
                toast({
                  title: 'Template Populated',
                  description: `Loaded ${inserted.length} line items for ${thisTemplate.name}`,
                });
              }
              break;
            }
          }
        }
      }
      
      const { data: templateFlag } = await supabaseClient
        .from('estimate_calculation_templates')
        .select('exclude_overhead_profit, target_profit_percentage')
        .eq('id', templateId)
        .maybeSingle();
      // Cost-only templates: items are pass-through (no overhead, profit or tax).
      const templateIsCostOnly = !!templateFlag?.exclude_overhead_profit;
      // New estimates start from the template's own profit margin; saved
      // estimates keep the margin they were priced with.
      if (!existingEstimateId && templateFlag?.target_profit_percentage != null) {
        setConfig({ profitMarginPercent: Number(templateFlag.target_profit_percentage) });
      }

      // Calculate quantities using measurement context and convert to LineItem format
      const items: LineItem[] = (data || []).map((item: TemplateLineItem) => {
        const calculatedQty = measurementContext 
          ? evaluateFormula(item.qty_formula, measurementContext) 
          : 0;
        const lineTotal = calculatedQty * item.unit_cost;
        const description = generateDynamicDescription(item, calculatedQty);
        
        return {
          id: item.id,
          item_name: item.item_name,
          description,
          item_type: item.item_type as 'material' | 'labor' | 'turnkey',
          qty: calculatedQty,
          qty_original: calculatedQty,
          unit: item.unit,
          unit_cost: item.unit_cost,
          unit_cost_original: item.unit_cost,
          line_total: lineTotal,
          is_override: false,
          sort_order: item.sort_order,
          trade_type: 'roofing',
          trade_label: 'Roofing',
          exclude_from_overhead: templateIsCostOnly,
        };
      });
      
      // Store in per-trade map for the roofing trade section
      const roofingSection = tradeSections.find(t => t.tradeType === 'roofing');
      if (roofingSection) {
        setTradeLineItems(prev => ({ ...prev, [roofingSection.id]: items }));
      } else {
        setLineItems(items);
      }
    } catch (error) {
      console.error('Error fetching template items:', error);
      setLineItems([]);
    } finally {
      setFetchingItems(false);
    }
  };

  const handleSeedTemplates = async () => {
    setSeeding(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data: profile } = await supabaseClient
        .from('profiles')
        .select('tenant_id, active_tenant_id')
        .eq('id', user.id)
        .single();

      const tenantId = profile?.active_tenant_id || profile?.tenant_id;
      if (!tenantId) throw new Error('No tenant found');

      const result = await seedBrandTemplates(tenantId);

      if (result.success && result.itemsCreated > 0) {
        toast({
          title: 'Templates Seeded Successfully',
          description: `Created ${result.templatesCreated} templates with ${result.itemsCreated} line items`
        });
        await fetchTemplates();
        if (selectedTemplateId) {
          await fetchLineItems(selectedTemplateId);
        }
      } else if (result.itemsCreated === 0) {
        throw new Error(result.error || 'No items were created - check database permissions');
      } else {
        throw new Error(result.error || 'Seeding failed');
      }
    } catch (error) {
      console.error('Error seeding templates:', error);
      toast({
        title: 'Error',
        description: error instanceof Error ? error.message : 'Failed to seed templates',
        variant: 'destructive'
      });
    } finally {
      setSeeding(false);
    }
  };

  const fetchTemplates = async (): Promise<void> => {
    try {
      const { data: { user } } = await supabaseClient.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data: profile } = await supabaseClient
        .from('profiles')
        .select('tenant_id, active_tenant_id')
        .eq('id', user.id)
        .single();

      const tenantId = effectiveTenantIdRef.current || profile?.active_tenant_id || profile?.tenant_id;
      if (!tenantId) throw new Error('No tenant found');

      const result = await supabaseClient
        .from('estimate_calculation_templates')
        .select('id, name, roof_type, template_category')
        .eq('tenant_id', tenantId)
        .eq('is_active', true)
        .order('roof_type')
        .order('name');

      if (result.error) throw result.error;
      
      const templatesData = (result.data || []).map((t: any) => ({
        id: t.id,
        name: t.name,
        roof_type: t.roof_type || 'other',
        template_category: t.template_category || 'general'
      }));
      
      setTemplates(templatesData);
    } catch (error) {
      console.error('Error fetching templates:', error);
      toast({
        title: 'Error',
        description: 'Failed to load estimate templates',
        variant: 'destructive'
      });
    } finally {
      setLoading(false);
    }
  };

  const loadSelectedTemplate = async (): Promise<void> => {
    try {
      const result = await supabaseClient
        .from('pipeline_entries')
        .select('metadata')
        .eq('id', pipelineEntryId)
        .single();

      if (result.error) throw result.error;

      // NOTE: We intentionally do NOT auto-select on load.
      // User must explicitly select a template to start working.
      // The saved preference is available in metadata but we don't auto-populate.
      // This keeps the template area blank until user action.
      
      // NOTE: We intentionally do NOT auto-enable editing mode here.
      // Editing mode should ONLY be activated by:
      // 1. URL param ?editEstimate=... (from clicking Edit on a saved estimate)
      // 2. User explicitly clicking an "Edit" button
      // The linked estimate ID is stored in metadata but doesn't trigger edit mode.
    } catch (error) {
      console.error('Error loading selected template:', error);
    }
  };

  const handleTemplateSelect = (templateId: string) => {
    setSelectedTemplateId(templateId);
    if (templateId === BLANK_TEMPLATE_ID) {
      // Blank template: clear roofing line items in per-trade map
      const roofingSection = tradeSections.find(t => t.tradeType === 'roofing');
      if (roofingSection) {
        setTradeLineItems(prev => ({ ...prev, [roofingSection.id]: [] }));
      } else {
        setLineItems([]);
      }
      setTemplateAttachments([]);
      if (!isEditingLoadedEstimate && !existingEstimateId) {
        setIsCreatingNewEstimate(true);
      }
      return;
    }
     // Fetch any template attachments (e.g., metal roof flyers)
     fetchTemplateAttachments(templateId);
    // Auto-enable creating mode when template is selected (unless already editing an existing estimate)
    if (!isEditingLoadedEstimate && !existingEstimateId) {
      setIsCreatingNewEstimate(true);
    }
    resetToOriginal();
  };

  // Handle template selection for ANY trade (roofing or non-roofing)
  const handleTradeTemplateSelect = async (tradeSectionId: string, tradeType: string, templateId: string, isPrimaryRoofing: boolean = true) => {
    const tradeConfig = AVAILABLE_TRADES.find(t => t.value === tradeType);
    const tradeLabel = tradeConfig?.label || tradeType;

    // For the PRIMARY roofing trade, also maintain backward compat with selectedTemplateId.
    // Secondary roofing sections (e.g. detached structures) keep their own templateId only.
    if (tradeType === 'roofing' && isPrimaryRoofing) {
      handleTemplateSelect(templateId);
    }

    if (templateId === BLANK_TEMPLATE_ID) {
      // Blank template: start with empty items tagged with trade context
      setTradeLineItems(prev => ({ ...prev, [tradeSectionId]: [] }));
      if (!isEditingLoadedEstimate && !existingEstimateId) {
        setIsCreatingNewEstimate(true);
      }
      return;
    }

    // Fetch template items for this trade
    try {
      let { data, error } = await supabaseClient
        .from('estimate_calc_template_items')
        .select('id, item_name, description, unit, unit_cost, qty_formula, item_type, sort_order')
        .eq('calc_template_id', templateId)
        .eq('active', true)
        .order('item_type', { ascending: false })
        .order('sort_order');

      if (error) throw error;

      // Auto-repair: if template has 0 items, copy from a same-named reference template
      if (!data || data.length === 0) {
        console.log(`[TEMPLATE_REPAIR] Trade ${tradeType} template has 0 items, looking for reference...`);
        const { data: thisTemplate } = await supabaseClient
          .from('estimate_calculation_templates')
          .select('name')
          .eq('id', templateId)
          .single();
        
        if (thisTemplate?.name) {
          const { data: referenceTemplates } = await supabaseClient
            .from('estimate_calculation_templates')
            .select('id')
            .eq('name', thisTemplate.name)
            .neq('id', templateId);
          
          for (const ref of (referenceTemplates || [])) {
            const { data: refItems } = await supabaseClient
              .from('estimate_calc_template_items')
              .select('item_name, description, unit, unit_cost, qty_formula, item_type, sort_order, active')
              .eq('calc_template_id', ref.id)
              .eq('active', true)
              .order('sort_order');
            
            if (refItems && refItems.length > 0) {
              console.log(`[TEMPLATE_REPAIR] Copying ${refItems.length} items from reference ${ref.id}`);
              const itemsToInsert = refItems.map((item: any) => ({
                ...item,
                calc_template_id: templateId,
              }));
              const { data: inserted, error: insertErr } = await supabaseClient
                .from('estimate_calc_template_items')
                .insert(itemsToInsert)
                .select('id, item_name, description, unit, unit_cost, qty_formula, item_type, sort_order');
              
              if (!insertErr && inserted) {
                data = inserted;
                toast({
                  title: 'Template Populated',
                  description: `Loaded ${inserted.length} line items for ${thisTemplate.name}`,
                });
              }
              break;
            }
          }
        }
      }

      const { data: templateFlag } = await supabaseClient
        .from('estimate_calculation_templates')
        .select('exclude_overhead_profit, target_profit_percentage')
        .eq('id', templateId)
        .maybeSingle();
      // Cost-only templates: items are pass-through (no overhead, profit or tax).
      const templateIsCostOnly = !!templateFlag?.exclude_overhead_profit;
      // New estimates start from the template's own profit margin; saved
      // estimates keep the margin they were priced with.
      if (!existingEstimateId && templateFlag?.target_profit_percentage != null) {
        setConfig({ profitMarginPercent: Number(templateFlag.target_profit_percentage) });
      }

      const items: LineItem[] = (data || []).map((item: TemplateLineItem) => {
        const calculatedQty = measurementContext 
          ? evaluateFormula(item.qty_formula, measurementContext) 
          : 0;
        const lineTotal = calculatedQty * item.unit_cost;
        const description = generateDynamicDescription(item, calculatedQty);

        return {
          id: `${tradeSectionId}_${item.id}`,
          item_name: item.item_name,
          description,
          item_type: item.item_type as 'material' | 'labor' | 'turnkey',
          qty: calculatedQty,
          qty_original: calculatedQty,
          unit: item.unit,
          unit_cost: item.unit_cost,
          unit_cost_original: item.unit_cost,
          line_total: lineTotal,
          is_override: false,
          sort_order: item.sort_order,
          trade_type: tradeType,
          trade_label: tradeLabel,
          exclude_from_overhead: templateIsCostOnly,
        };
      });

      setTradeLineItems(prev => ({ ...prev, [tradeSectionId]: items }));

      // Auto-enable creating mode
      if (!isEditingLoadedEstimate && !existingEstimateId) {
        setIsCreatingNewEstimate(true);
      }
    } catch (error) {
      console.error(`Error fetching template items for trade ${tradeType}:`, error);
    }
  };

   // Fetch template attachments (e.g., metal roof flyer for 5V/Standing Seam templates)
   // Falls back to roof_type-based attachments if no template-specific ones found
   const fetchTemplateAttachments = async (templateId: string) => {
     try {
       // First, try template-specific attachments
       const { data, error } = await supabaseClient
         .from('estimate_template_attachments')
         .select(`
           document_id,
           attachment_order,
           documents!inner(file_path, filename)
         `)
         .eq('template_id', templateId)
         .order('attachment_order');
       
       if (error) {
         console.error('[fetchTemplateAttachments] Error:', error);
         setTemplateAttachments([]);
         return;
       }
       
       if (data && data.length > 0) {
         const attachments = data.map((d: any) => ({
           document_id: d.document_id,
           file_path: d.documents.file_path,
           filename: d.documents.filename,
           attachment_order: d.attachment_order,
         }));
         setTemplateAttachments(attachments);
         console.log(`[fetchTemplateAttachments] Found ${attachments.length} template-specific attachments:`, attachments.map(a => a.filename));
       } else {
         // No template-specific attachments - try roof_type-based fallback
         const selectedTemplate = templates.find(t => t.id === templateId);
         if (selectedTemplate?.roof_type) {
           console.log(`[fetchTemplateAttachments] No template attachments, checking roof_type fallback for: ${selectedTemplate.roof_type}`);
           
           // Find any template of the same roof_type that HAS attachments
           const { data: roofTypeAttachments, error: rtError } = await supabaseClient
             .from('estimate_template_attachments')
             .select(`
               document_id,
               attachment_order,
               documents!inner(file_path, filename),
               estimate_templates!inner(roof_type)
             `)
             .eq('estimate_templates.roof_type', selectedTemplate.roof_type)
             .order('attachment_order')
             .limit(5);
           
           if (!rtError && roofTypeAttachments && roofTypeAttachments.length > 0) {
             // Dedupe by document_id in case multiple templates have same attachment
             const uniqueAttachments = new Map<string, any>();
             for (const d of roofTypeAttachments) {
               if (!uniqueAttachments.has(d.document_id)) {
                 uniqueAttachments.set(d.document_id, {
                   document_id: d.document_id,
                   file_path: (d.documents as any).file_path,
                   filename: (d.documents as any).filename,
                   attachment_order: d.attachment_order,
                 });
               }
             }
             const attachments = Array.from(uniqueAttachments.values());
             setTemplateAttachments(attachments);
             console.log(`[fetchTemplateAttachments] Found ${attachments.length} roof_type fallback attachments for ${selectedTemplate.roof_type}:`, attachments.map(a => a.filename));
           } else {
             setTemplateAttachments([]);
           }
         } else {
           setTemplateAttachments([]);
         }
       }
     } catch (err) {
       console.error('[fetchTemplateAttachments] Exception:', err);
       setTemplateAttachments([]);
     }
   };

  const handleSaveEstimate = async () => {
    if (existingEstimateId) {
      await handleSaveLineItemChanges();
    } else {
      await handleCreateEstimate();
    }
  };

  const handleCreateEstimate = async () => {
    // Allow creation when there is priced estimate content, even if the optional tier/template state is blank.
    if (!hasSaveableEstimateContent) {
      toast({
        title: 'Nothing to save yet',
        description: 'Select a template or add estimate items before saving.',
        variant: 'destructive'
      });
      return;
    }
    
    setCreating(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data: profile } = await supabaseClient
        .from('profiles')
        .select('tenant_id, active_tenant_id')
        .eq('id', user.id)
        .single();

      const tenantId = profile?.active_tenant_id || profile?.tenant_id;
      if (!tenantId) throw new Error('No tenant found');

      const { data: pipelineEntry } = await supabaseClient
        .from('pipeline_entries')
        .select('contact_id, metadata, contacts(first_name, last_name, address_street, address_city, address_state, address_zip)')
        .eq('id', pipelineEntryId)
        .single();

      const contact = pipelineEntry?.contacts;
      const metadata = (pipelineEntry?.metadata as any) || {};

      const roofAreaSqFt =
        metadata?.comprehensive_measurements?.roof_area_sq_ft ??
        metadata?.comprehensive_measurements?.total_area_sqft ??
        0;

      // Get tenant name for prefix
      const { data: tenant } = await supabaseClient
        .from('tenants')
        .select('name')
        .eq('id', tenantId)
        .single();

      // Generate tenant prefix (first 3 letters, uppercase)
      const tenantPrefix = tenant?.name?.replace(/[^a-zA-Z]/g, '').substring(0, 3).toUpperCase() || 'EST';

      // Count only this tenant's estimates for unique numbering + add random suffix to prevent collisions
      const { count } = await supabaseClient
        .from('enhanced_estimates')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId);

      const timestamp = Date.now().toString(36).slice(-4);
      const estimateNumber = `${tenantPrefix}-${String((count || 0) + 1).padStart(5, '0')}-${timestamp}`;

      const customerName = contact
        ? `${contact.first_name || ''} ${contact.last_name || ''}`.trim()
        : '';

      const customerAddressParts = [
        contact?.address_street,
        [contact?.address_city, contact?.address_state].filter(Boolean).join(', '),
        contact?.address_zip
      ].filter(Boolean);

      const customerAddress = customerAddressParts.join(' • ');

      const propertyDetails = {
        address_line1: contact?.address_street || '',
        city: contact?.address_city || '',
        state: contact?.address_state || '',
        zip_code: contact?.address_zip || '',
        contact_id: pipelineEntry?.contact_id || null
      };

      // Generate 2-word short description using roof_type for accurate categorization
      const templateName = selectedTemplate?.name || 'Custom';
      const roofType = selectedTemplate?.roof_type || 'shingle';
      
      // Extract descriptor based on roof type and template name
      const getDescriptor = (name: string, type: string): string => {
        if (type === 'metal') {
          if (name.toLowerCase().includes('5v')) return '5V Metal';
          if (name.toLowerCase().includes('snap')) return 'SnapLok';
          if (name.toLowerCase().includes('standing')) return 'Standing Seam';
          return 'Metal';
        }
        if (type === 'shingle') {
          if (name.toLowerCase().includes('gaf')) return 'GAF';
          if (name.toLowerCase().includes('owens')) return 'Owens Corning';
          if (name.toLowerCase().includes('certainteed')) return 'CertainTeed';
          return 'Shingle';
        }
        if (type === 'tile') return 'Tile';
        if (type === 'flat') return 'Flat';
        if (type === 'slate') return 'Slate';
        if (type === 'cedar') return 'Cedar';
        return type.charAt(0).toUpperCase() + type.slice(1);
      };
      
      const descriptor = getDescriptor(templateName, roofType);
      const priceWord = breakdown.sellingPrice > 20000 ? 'Premium' : 
                        breakdown.sellingPrice > 10000 ? 'Standard' : 'Basic';
      const shortDescription = `${descriptor} ${priceWord}`;
      const normalizedTemplateId = selectedTemplateId && selectedTemplateId !== BLANK_TEMPLATE_ID
        ? selectedTemplateId
        : null;

      // Build line items JSON for storage
      const lineItemsJson = buildStoredLineItems(materialItems, laborItems, turnkeyItems, changeOrderItems);

      const preTaxGrossProfit = breakdown.preTaxSellingPrice - breakdown.materialsTotal - breakdown.laborTotal - breakdown.overheadAmount;
      const actualProfitPercent = breakdown.preTaxSellingPrice > 0
        ? clampProfitPercent((preTaxGrossProfit / breakdown.preTaxSellingPrice) * 100)
        : 0;

      const { data: newEstimate, error: createError } = await supabaseClient
        .from('enhanced_estimates')
        .insert({
          tenant_id: tenantId,
          pipeline_entry_id: pipelineEntryId,
          estimate_number: estimateNumber,
          status: 'draft',
          template_id: normalizedTemplateId,
          display_name: estimateDisplayName.trim() || null,
          pricing_tier: estimatePricingTier || null,
          customer_name: customerName,
          customer_address: customerAddress,
          property_details: propertyDetails,
          roof_area_sq_ft: roofAreaSqFt,
          material_cost: breakdown.materialsTotal,
          material_total: breakdown.materialsTotal,
          labor_cost: breakdown.laborTotal,
          labor_total: breakdown.laborTotal,
          materials_total: breakdown.materialsTotal,
          overhead_amount: breakdown.overheadAmount,
          overhead_percent: config.overheadPercent,
          subtotal: breakdown.totalCost,
          selling_price: breakdown.sellingPrice,
          fixed_selling_price: isFixedPrice ? fixedPrice : null,
          is_fixed_price: isFixedPrice,
          rep_commission_percent: config.repCommissionPercent,
          rep_commission_amount: breakdown.repCommissionAmount,
          actual_profit_amount: Math.round(preTaxGrossProfit * 100) / 100,
          actual_profit_percent: actualProfitPercent,
          sales_tax_rate: config.salesTaxEnabled ? config.salesTaxRate : 0,
          sales_tax_amount: breakdown.salesTaxAmount,
          total_with_tax: breakdown.totalWithTax,
          line_items: lineItemsJson,
          pdf_url: null,
          short_description: shortDescription,
          calculation_metadata: {
            source: 'multi_template_selector',
            selected_template_id: normalizedTemplateId,
            pricing_config: config,
          },
          created_by: user.id
        })
        .select()
        .single();

      if (createError) throw createError;

      // Prepare PDF data and show template for capture
      // Use robust fallback for estimate name: user-set display name > template name > default
      const pdfEstimateName = estimateDisplayName || selectedTemplate?.name || 'ROOFING ESTIMATE';
      setPdfData({
        estimateNumber,
        estimateName: pdfEstimateName,
        customerName,
        customerAddress,
        customerPhone: contact?.phone,
        customerEmail: contact?.email,
        companyInfo,
        companyLocations,
        materialItems,
        laborItems,
        turnkeyItems,
        changeOrderItems,
        breakdown,
        config,
        finePrintContent,
        warrantyTerms,
        options: pdfOptions,
        templateAttachments,
      });
      setShowPDFTemplate(true);

      // Wait for attachments to fully render before capturing
      const maxWaitMs = 15000;
      const pollIntervalMs = 200;
      let waited = 0;

      while (waited < maxWaitMs) {
        await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
        waited += pollIntervalMs;
        
        const container = document.getElementById('estimate-pdf-pages');
        if (!container) continue;
        
        const loadingIndicators = container.querySelectorAll('.animate-spin');
        const pageCount = container.querySelectorAll('[data-report-page]').length;
        
        if (loadingIndicators.length === 0 && pageCount > 0) {
          console.log(`[PDF] Attachments ready after ${waited}ms, ${pageCount} pages found`);
          break;
        }
      }

      // Final delay for render stability
      await new Promise(resolve => setTimeout(resolve, 300));

      // Generate PDF using multi-page generator with correct element ID
      toast({ title: 'Generating PDF...', description: 'Please wait while we create your estimate document.' });
      
      let pdfBlob: Blob | null = null;
      let signatureAnchorCaptured: any = null;
      try {
        const pdfResult = await generateMultiPagePDF('estimate-pdf-pages', 1, {
          filename: `${estimateNumber}.pdf`,
          format: 'letter',
          orientation: 'portrait',
        });
        
        if (pdfResult.success && pdfResult.blob) {
          pdfBlob = pdfResult.blob;
          signatureAnchorCaptured = pdfResult.signatureAnchor || null;
        } else {
          console.error('PDF generation failed:', pdfResult.error);
        }
      } catch (pdfError) {
        console.error('PDF generation failed:', pdfError);
      }

       // Merge template attachments (e.g., metal roof flyer) if any exist
       if (pdfBlob && templateAttachments.length > 0) {
         try {
           console.log(`[handleCreateEstimate] Merging ${templateAttachments.length} template attachments...`);
           
           // Get storage URLs for attachment documents
           const attachmentUrls = templateAttachments.map(att => {
             const { data } = supabase.storage
               .from('company-docs')
               .getPublicUrl(att.file_path);
             return data.publicUrl;
           });
           
           console.log('[handleCreateEstimate] Attachment URLs:', attachmentUrls);
           
           // Dynamically import and merge
           const { mergeEstimateWithAttachments } = await import('@/lib/pdfMerger');
           pdfBlob = await mergeEstimateWithAttachments(pdfBlob, attachmentUrls);
           
           console.log(`📎 Merged ${templateAttachments.length} attachments into estimate PDF`);
           toast({ 
             title: 'Attachments Added', 
             description: `Added ${templateAttachments.length} product document(s) to estimate PDF` 
           });
         } catch (mergeError) {
           console.error('[handleCreateEstimate] Failed to merge attachments:', mergeError);
           // Continue with original PDF if merge fails
         }
       }

      // Hide PDF template
      setShowPDFTemplate(false);
      setPdfData(null);

      let pdfUrl: string | null = null;

      // Upload PDF to storage if blob was generated
      if (pdfBlob) {
        const result = await saveEstimatePdf({
          pdfBlob,
          pipelineEntryId,
          tenantId,
          estimateNumber,
          description: shortDescription,
          userId: user.id,
          estimateDisplayName: estimateDisplayName.trim() || null,
          estimatePricingTier: estimatePricingTier || null,
          signatureAnchor: signatureAnchorCaptured,
        });

        if (result.success && result.filePath) {
          pdfUrl = result.filePath;
        } else {
          console.error('PDF save failed:', result.error);
          toast({ 
            title: 'PDF Upload Failed', 
            description: 'Estimate saved but PDF could not be uploaded.',
            variant: 'destructive' 
          });
        }
      } else {
        console.warn('Estimate saved without PDF - generation failed');
      }

      if (pdfUrl || signatureAnchorCaptured) {
        await supabaseClient
          .from('enhanced_estimates')
          .update({
            pdf_url: pdfUrl,
            signature_anchor: signatureAnchorCaptured,
          })
          .eq('id', newEstimate.id);
      }

      // Update pipeline entry metadata - set BOTH enhanced_estimate_id and selected_estimate_id
      await supabaseClient
        .from('pipeline_entries')
        .update({
          metadata: {
            ...metadata,
            selected_template_id: selectedTemplateId,
            estimate_created_at: new Date().toISOString(),
            enhanced_estimate_id: newEstimate.id,
            selected_estimate_id: newEstimate.id  // Also set as selected so Materials/Labor tabs load it
          }
        })
        .eq('id', pipelineEntryId);

      // Invalidate saved estimates query and selection-related queries to refresh everything
      queryClient.invalidateQueries({ queryKey: ['saved-estimates', pipelineEntryId] });
      queryClient.invalidateQueries({ queryKey: ['pipeline-entry-metadata', pipelineEntryId] });
      queryClient.invalidateQueries({ queryKey: ['pipeline-selected-estimate', pipelineEntryId] });
      queryClient.invalidateQueries({ queryKey: ['enhanced-estimate-items', pipelineEntryId] });
      queryClient.invalidateQueries({ queryKey: ['hyperlink-data', pipelineEntryId] });

      clearTradeEstimateSnapshots(pipelineEntryId);
      deleteAutoDraftsForPipeline(pipelineEntryId).then(() =>
        queryClient.invalidateQueries({ queryKey: ['saved-estimates', pipelineEntryId] })
      );
      setShowDraftRecovered(false);

      toast({
        title: 'Estimate Created',
        description: `Estimate ${estimateNumber} has been saved${pdfUrl ? ' with PDF' : ''}`
      });

      // Call the callback if provided
      if (onEstimateCreated) {
        onEstimateCreated(newEstimate.id);
      }

      // Reset the form
      setSelectedTemplateId('');
      setIsCreatingNewEstimate(false);
      resetToOriginal();

    } catch (error: any) {
      console.error('Error creating estimate:', error, {
        message: error?.message,
        details: error?.details,
        hint: error?.hint,
        code: error?.code,
      });
      setShowPDFTemplate(false);
      setPdfData(null);
      const detail = error?.message || error?.details || error?.hint || 'Unknown error';
      toast({
        title: 'Failed to create estimate',
        description: detail,
        variant: 'destructive'
      });
    } finally {
      setCreating(false);
    }
  };

  // Handle saving line item changes for existing estimate
  const handleSaveLineItemChanges = async () => {
    if (!existingEstimateId || lineItems.length === 0) return;
    
    setSavingLineItems(true);
    let saveSucceeded = false;
    let tenantId: string | null = null;
    let userId: string | null = null;
    
    try {
      const lineItemsJson = buildStoredLineItems(materialItems, laborItems, turnkeyItems, changeOrderItems);

      const { data, error } = await supabase.functions.invoke('update-estimate-line-items', {
        body: {
          estimate_id: existingEstimateId,
          line_items: lineItemsJson,
          selling_price: breakdown.sellingPrice,
          pricing_config: config,
          display_name: estimateDisplayName,
          pricing_tier: estimatePricingTier
        }
      });

      if (error) throw error;
      saveSucceeded = true;

      // Get tenant info for PDF upload (needed for background task)
      const { data: { user } } = await supabase.auth.getUser();
      userId = user?.id || null;
      const { data: profile } = await supabaseClient
        .from('profiles')
        .select('tenant_id, active_tenant_id')
        .eq('id', user?.id)
        .single();
      tenantId = profile?.active_tenant_id || profile?.tenant_id;

      // Show success immediately after database save
      clearTradeEstimateSnapshots(pipelineEntryId);
      deleteAutoDraftsForPipeline(pipelineEntryId).then(() =>
        queryClient.invalidateQueries({ queryKey: ['saved-estimates', pipelineEntryId] })
      );
      setShowDraftRecovered(false);
      toast({
        title: 'Changes Saved',
        description: 'Estimate updated. Regenerating PDF...'
      });

    } catch (error) {
      console.error('Error saving line item changes:', error);
      const { describeEdgeFunctionError } = await import('@/lib/describeEdgeError');
      const described = describeEdgeFunctionError('update-estimate-line-items', error);
      toast({
        title: 'Failed to save line item changes',
        description: described.toastMessage,
        variant: 'destructive'
      });
    } finally {
      // ALWAYS reset saving state immediately after database operation
      setSavingLineItems(false);
    }

    // If save succeeded, regenerate PDF in background (non-blocking)
    if (saveSucceeded && editingEstimateNumber && tenantId && userId) {
      const estimateIdToUpdate = existingEstimateId;
      const estimateNumberToUpdate = editingEstimateNumber;
      const tenantIdForPdf = tenantId;
      const userIdForPdf = userId;
      
      // Reset UI state immediately - don't wait for PDF
      queryClient.invalidateQueries({ queryKey: ['saved-estimates', pipelineEntryId] });
      resetToOriginal();
      setExistingEstimateId(null);
      setEditingEstimateNumber(null);
      setIsEditingLoadedEstimate(false);
      setEditEstimateProcessed(false);
      setSelectedTemplateId(null);
      setLineItems([]);

      // Fire-and-forget PDF regeneration
      (async () => {
        try {
          // Prepare PDF data and show template for capture
          // Use robust fallback for estimate name
          const pdfEstimateName = estimateDisplayName || selectedTemplate?.name || 'ROOFING ESTIMATE';
          setPdfData({
            estimateNumber: estimateNumberToUpdate,
            estimateName: pdfEstimateName,
            customerName: customerInfo?.name,
            customerAddress: customerInfo?.address,
            companyInfo,
            companyLocations,
            materialItems,
            laborItems,
            turnkeyItems,
            changeOrderItems,
            breakdown,
            config,
            finePrintContent,
            warrantyTerms,
            options: pdfOptions,
            templateAttachments,
          });
          setShowPDFTemplate(true);

          // Wait for attachments to fully render before capturing
          const maxWaitMs = 15000;
          const pollIntervalMs = 200;
          let waited = 0;

          while (waited < maxWaitMs) {
            await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
            waited += pollIntervalMs;
            
            const container = document.getElementById('estimate-pdf-pages');
            if (!container) continue;
            
            const loadingIndicators = container.querySelectorAll('.animate-spin');
            const pageCount = container.querySelectorAll('[data-report-page]').length;
            
            if (loadingIndicators.length === 0 && pageCount > 0) {
              console.log(`[PDF Background] Attachments ready after ${waited}ms, ${pageCount} pages found`);
              break;
            }
          }

          // Final delay for render stability
          await new Promise(resolve => setTimeout(resolve, 300));

          // Generate PDF
          let pdfBlob: Blob | null = null;
          let regenSignatureAnchor: any = null;
          try {
            const pdfResult = await generateMultiPagePDF('estimate-pdf-pages', 1, {
              filename: `${estimateNumberToUpdate}.pdf`,
              format: 'letter',
              orientation: 'portrait',
            });
            
            if (pdfResult.success && pdfResult.blob) {
              pdfBlob = pdfResult.blob;
              regenSignatureAnchor = pdfResult.signatureAnchor || null;
            }
          } catch (pdfError) {
            console.error('PDF regeneration failed:', pdfError);
          }

          // Hide PDF template
          setShowPDFTemplate(false);
          setPdfData(null);

          // Upload new PDF to storage (replaces old via upsert)
          if (pdfBlob) {
            const result = await saveEstimatePdf({
              pdfBlob,
              pipelineEntryId,
              tenantId: tenantIdForPdf,
              estimateNumber: estimateNumberToUpdate,
              description: `Updated estimate ${estimateNumberToUpdate}`,
              userId: userIdForPdf,
              estimateId: estimateIdToUpdate,
              signatureAnchor: regenSignatureAnchor,
            });
            
            if (result.success && result.filePath) {
              // Update pdf_url in database
              await supabaseClient
                .from('enhanced_estimates')
                .update({ pdf_url: result.filePath })
                .eq('id', estimateIdToUpdate);
            }
          }
        } catch (err) {
          console.warn('Background PDF regeneration failed:', err);
          setShowPDFTemplate(false);
          setPdfData(null);
          toast({
            title: 'PDF Update Note',
            description: 'Estimate saved but PDF could not be updated',
          });
        }
      })();
    } else if (saveSucceeded) {
      // Save succeeded but missing info for PDF - still reset UI
      queryClient.invalidateQueries({ queryKey: ['saved-estimates', pipelineEntryId] });
      resetToOriginal();
      setExistingEstimateId(null);
      setEditingEstimateNumber(null);
      setIsEditingLoadedEstimate(false);
      setEditEstimateProcessed(false);
      setSelectedTemplateId(null);
      setLineItems([]);
    }
  };

  // Wrap updateLineItem to also sync changes into tradeLineItems
  const handleUpdateLineItem = (id: string, updates: Partial<LineItem>) => {
    updateLineItem(id, updates);
    // Also update tradeLineItems so merge effect doesn't overwrite edits
    setTradeLineItems(prev => {
      let foundInTradeItems = false;
      const next = { ...prev };
      for (const key of Object.keys(next)) {
        next[key] = next[key].map(item => {
          if (item.id !== id) return item;
          foundInTradeItems = true;
          const updated = { ...item, ...updates, is_override: updates.is_override ?? true };
          // Recalculate line_total when qty or unit_cost changes
          if ('qty' in updates || 'unit_cost' in updates) {
            updated.line_total = (updated.qty || 0) * (updated.unit_cost || 0);
          }
          return updated;
        });
      }
      if (!foundInTradeItems) return prev;
      return next;
    });
  };

  const handleResetItem = (id: string) => {
    const item = lineItems.find(i => i.id === id);
    if (item) {
      handleUpdateLineItem(id, {
        qty: item.qty_original,
        unit_cost: item.unit_cost_original,
        is_override: false,
      });
    }
  };

  // Inline import handlers
  const handleImportFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      if (selectedFile.type !== 'application/pdf') {
        setImportError('Please upload a PDF file');
        return;
      }
      setImportFile(selectedFile);
      setImportError(null);
      setImportParsedData(null);
    }
  };

  const handleUploadAndAnalyze = useCallback(async () => {
    if (!importFile) return;

    setImportUploading(true);
    setImportAnalyzing(false);
    setImportError(null);

    try {
      const arrayBuffer = await importFile.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64 = btoa(binary);

      setImportUploading(false);
      setImportAnalyzing(true);

      const { data, error: fnError } = await supabase.functions.invoke('roof-report-ingest', {
        body: {
          base64_pdf: base64,
          lead_id: pipelineEntryId,
          skipDiagram: true,
        },
      });

      if (fnError) throw new Error(fnError.message || 'Failed to analyze report');
      if (!data?.ok) throw new Error(data?.message || 'Analysis failed');

      setImportParsedData(data.parsed as ParsedMeasurements);
      
      toast({
        title: 'Report Analyzed',
        description: `Detected ${data.provider} report with ${data.parsed?.total_area_sqft?.toLocaleString() || 0} sqft`,
      });
    } catch (err) {
      console.error('Import error:', err);
      setImportError(err instanceof Error ? err.message : 'Failed to process report');
      toast({
        title: 'Analysis Failed',
        description: err instanceof Error ? err.message : 'Could not analyze the report',
        variant: 'destructive',
      });
    } finally {
      setImportUploading(false);
      setImportAnalyzing(false);
    }
  }, [importFile, pipelineEntryId, toast]);

  const handleApplyImportedMeasurements = useCallback(async () => {
    if (!importParsedData) return;

    try {
      const { data: entry, error: fetchError } = await supabase
        .from('pipeline_entries')
        .select('metadata')
        .eq('id', pipelineEntryId)
        .single();

      if (fetchError) throw fetchError;

      const existingMetadata = (entry?.metadata as Record<string, any>) || {};

      // Build comprehensive measurements with BOTH key formats
      // - The original import keys (ridges_lf, eaves_lf, etc.)
      // - The keys useMeasurementContext expects (ridge_length, eave_length, etc.)
      const totalSquares = importParsedData.total_area_sqft ? importParsedData.total_area_sqft / 100 : 0;
      
      const comprehensiveMeasurements = {
        ...existingMetadata.comprehensive_measurements,
        // Original import keys
        roof_area_sq_ft: importParsedData.total_area_sqft,
        total_area_sqft: importParsedData.total_area_sqft,
        pitched_area_sqft: importParsedData.pitched_area_sqft,
        predominant_pitch: importParsedData.predominant_pitch,
        facet_count: importParsedData.facet_count,
        ridges_lf: importParsedData.ridges_ft,
        hips_lf: importParsedData.hips_ft,
        valleys_lf: importParsedData.valleys_ft,
        rakes_lf: importParsedData.rakes_ft,
        eaves_lf: importParsedData.eaves_ft,
        drip_edge_lf: importParsedData.drip_edge_ft,
        waste_table: importParsedData.waste_table,
        source: `imported_${importParsedData.provider}`,
        imported_at: new Date().toISOString(),
        // Keys expected by useMeasurementContext (for smart tag formulas)
        roof_squares: totalSquares,
        total_squares: totalSquares,
        eave_length: importParsedData.eaves_ft || 0,
        rake_length: importParsedData.rakes_ft || 0,
        ridge_length: importParsedData.ridges_ft || 0,
        hip_length: importParsedData.hips_ft || 0,
        valley_length: importParsedData.valleys_ft || 0,
        step_flashing_length: 0,
        penetration_count: 3,
        waste_factor_percent: 10,
      };

      const { error: updateError } = await supabase
        .from('pipeline_entries')
        .update({
          metadata: {
            ...existingMetadata,
            comprehensive_measurements: comprehensiveMeasurements,
            imported_report_provider: importParsedData.provider,
            imported_report_address: importParsedData.address,
          },
        })
        .eq('id', pipelineEntryId);

      if (updateError) throw updateError;

      toast({
        title: 'Measurements Applied',
        description: 'The imported measurements have been saved',
      });

      // Reset import state
      setIsImporting(false);
      setImportFile(null);
      setImportParsedData(null);
      setImportError(null);
      
      // Refresh measurement context
      queryClient.invalidateQueries({ queryKey: ['measurement-context', pipelineEntryId] });
      if (selectedTemplateId) {
        fetchLineItems(selectedTemplateId);
      }
    } catch (err) {
      console.error('Apply error:', err);
      toast({
        title: 'Failed to Apply',
        description: err instanceof Error ? err.message : 'Could not save measurements',
        variant: 'destructive',
      });
    }
  }, [importParsedData, pipelineEntryId, queryClient, selectedTemplateId, toast, fetchLineItems]);

  const handleCancelImport = () => {
    setIsImporting(false);
    setImportFile(null);
    setImportParsedData(null);
    setImportError(null);
  };

  const formatNumber = (val: number | null | undefined): string => {
    if (val === null || val === undefined) return '—';
    return val.toLocaleString();
  };

  const selectedTemplate = useMemo(() => 
    templates.find(t => t.id === selectedTemplateId),
    [templates, selectedTemplateId]
  );

  // Handle PDF export with options - using multi-page generation for proper pagination
  const handleExportPDF = async (options: PDFComponentOptions) => {
    if (lineItems.length === 0) return;
    
    setIsExporting(true);
    setPdfOptions(options);
    
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data: profile } = await supabaseClient
        .from('profiles')
        .select('tenant_id, active_tenant_id')
        .eq('id', user.id)
        .single();

      const tenantId = profile?.active_tenant_id || profile?.tenant_id;
      if (!tenantId) throw new Error('No tenant found');

      // Use correct estimate number: real number when editing, draft otherwise
      const timestamp = Date.now().toString(36).slice(-4);
      const estimateNumber = editingEstimateNumber 
        ? editingEstimateNumber
        : `EST-DRAFT-${timestamp}`;

      // Use robust fallback for estimate name: user-set display name > template name > default
      const pdfEstimateName = estimateDisplayName || selectedTemplate?.name || 'ROOFING ESTIMATE';

      // Set up PDF data with company info and options for the paged document
      setPdfData({
        estimateNumber,
        estimateName: pdfEstimateName,
        customerName: customerInfo?.name || 'Customer',
        customerAddress: customerInfo?.address || '',
        customerPhone: customerInfo?.phone,
        customerEmail: customerInfo?.email,
        companyInfo,
        companyLocations,
        materialItems,
        laborItems,
        turnkeyItems,
        changeOrderItems,
        breakdown,
        config,
        finePrintContent: options.showCustomFinePrint ? finePrintContent : undefined,
        warrantyTerms,
        options,
        measurementSummary,
        templateAttachments,
      });
      setShowPDFTemplate(true);

      // Wait for attachments to fully render before capturing
      const maxWaitMs = 15000;
      const pollIntervalMs = 200;
      let waited = 0;

      while (waited < maxWaitMs) {
        await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
        waited += pollIntervalMs;
        
        const container = document.getElementById('estimate-pdf-pages');
        if (!container) continue;
        
        const loadingIndicators = container.querySelectorAll('.animate-spin');
        const pageCount = container.querySelectorAll('[data-report-page]').length;
        
        if (loadingIndicators.length === 0 && pageCount > 0) {
          console.log(`[PDF Export] Attachments ready after ${waited}ms, ${pageCount} pages found`);
          break;
        }
      }

      // Final delay for render stability
      await new Promise(resolve => setTimeout(resolve, 300));

      // Use multi-page PDF generation for proper pagination
      const result = await downloadMultiPagePDF('estimate-pdf-pages', 1, {
        filename: `${estimateNumber}.pdf`,
        customerName: customerInfo?.name || 'Customer',
        propertyAddress: customerInfo?.address || '',
      });

      setShowPDFTemplate(false);
      setPdfData(null);

      if (result.success) {
        toast({
          title: 'PDF Downloaded',
          description: `${estimateNumber}.pdf has been downloaded`
        });
      } else {
        throw new Error(result.error || 'PDF generation failed');
      }

      setShowExportDialog(false);
    } catch (error) {
      console.error('Error exporting PDF:', error);
      setShowPDFTemplate(false);
      setPdfData(null);
      toast({
        title: 'Export Failed',
        description: 'Failed to generate PDF',
        variant: 'destructive'
      });
    } finally {
      setIsExporting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Editing Mode Banner */}
      {existingEstimateId && (
        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 flex items-center gap-2">
          <Edit className="h-4 w-4 text-yellow-600" />
          <span className="text-yellow-800 font-medium">Editing Mode</span>
          <span className="text-yellow-700 text-sm">
            - {editingEstimateNumber || 'Estimate'} - Changes will update this estimate
          </span>
          <Button 
            variant="ghost" 
            size="sm" 
            onClick={handleCancelEdit}
            className="ml-auto h-7 text-yellow-700 hover:text-yellow-900 hover:bg-yellow-100"
          >
            <X className="h-4 w-4 mr-1" />
            Cancel Edit
          </Button>
        </div>
      )}

      {/* Draft Recovered Banner */}
      {showDraftRecovered && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 flex items-center gap-2">
          <RotateCcw className="h-4 w-4 text-blue-600" />
          <span className="text-blue-800 font-medium">Draft Recovered</span>
          <span className="text-blue-700 text-sm">
            — unsaved work was restored after the page reloaded
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDiscardDraft}
            className="ml-auto h-7 border-blue-300 text-blue-700 hover:bg-blue-100"
          >
            <Trash2 className="h-3.5 w-3.5 mr-1" />
            Discard Draft
          </Button>
        </div>
      )}

      {/* Build Estimate - Multi-Trade System */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <Hammer className="h-5 w-5" />
              Build Estimate
            </CardTitle>
            {tradeSections.length > 0 && (
              <Badge variant="secondary" className="text-xs">
                {tradeSections.length} {tradeSections.length === 1 ? 'trade' : 'trades'}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Trade Sections */}
          {tradeSections.map((trade, index) => {
            const tradeConfig = AVAILABLE_TRADES.find(t => t.value === trade.tradeType);
            const filteredTemplates = templates.filter(t => matchesTradeCategory(t.template_category, trade.tradeType));
            const firstRoofingId = tradeSections.find(t => t.tradeType === 'roofing')?.id;
            const isPrimaryRoofing = trade.tradeType === 'roofing' && trade.id === firstRoofingId;
            
            
            return (
              <Collapsible 
                key={trade.id} 
                open={!trade.isCollapsed}
                onOpenChange={(open) => {
                  setTradeSections(prev => prev.map(t => 
                    t.id === trade.id ? { ...t, isCollapsed: !open } : t
                  ));
                }}
              >
                <div className="border rounded-lg bg-muted/30">
                  <CollapsibleTrigger asChild>
                    <div className="flex items-center justify-between p-3 cursor-pointer hover:bg-muted/50 rounded-t-lg">
                      <div className="flex items-center gap-2">
                        {trade.isCollapsed ? (
                          <ChevronRight className="h-4 w-4 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-muted-foreground" />
                        )}
                        <span className="text-sm">{tradeConfig?.icon}</span>
                        <span className="font-medium text-sm">{trade.label}</span>
                        {trade.templateId && (
                          <Badge variant="outline" className="text-xs">
                            Template selected
                          </Badge>
                        )}
                      </div>
                      {/* Allow removing any trade except the last one */}
                      {tradeSections.length > 1 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                          onClick={(e) => {
                            e.stopPropagation();
                            setTradeSections(prev => prev.filter(t => t.id !== trade.id));
                            // Remove this trade's line items from the per-trade map
                            setTradeLineItems(prev => {
                              const next = { ...prev };
                              delete next[trade.id];
                              return next;
                            });
                            // If this was the primary roofing trade, clear selectedTemplateId
                            if (isPrimaryRoofing) {
                              setSelectedTemplateId('');
                            }
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="px-3 pb-3 space-y-3">
                      <TemplateCombobox
                        templates={filteredTemplates}
                        value={isPrimaryRoofing ? selectedTemplateId : trade.templateId}
                        onValueChange={(templateId) => {
                          setTradeSections(prev => prev.map(t =>
                            t.id === trade.id ? { ...t, templateId } : t
                          ));
                          // Use unified handler for ALL trades
                          handleTradeTemplateSelect(trade.id, trade.tradeType, templateId, isPrimaryRoofing);
                        }}
                        placeholder={`Select ${trade.label} Template...`}
                        disabled={isEditingLoadedEstimate && isPrimaryRoofing}
                      />

                      {/* Hint for roofing when creating new */}
                      {isPrimaryRoofing && !isEditingLoadedEstimate && !selectedTemplateId && isCreatingNewEstimate && (
                        <div className="p-3 bg-primary/10 border border-primary/20 rounded-lg">
                          <p className="text-sm text-primary">
                            Select a template above to create a new estimate option for this project.
                          </p>
                        </div>
                      )}
                    </div>
                  </CollapsibleContent>
                </div>
              </Collapsible>
            );
          })}

          {/* Add Trade Button */}
          {(() => {
            const addedTradeTypes = tradeSections.map(t => t.tradeType);
            // Roofing can be added multiple times (e.g. detached garage, second structure).
            // All other trades remain single-instance.
            const availableTrades = AVAILABLE_TRADES.filter(t =>
              enabledTrades.includes(t.value) &&
              (t.value === 'roofing' || !addedTradeTypes.includes(t.value))
            );

            if (availableTrades.length === 0) return null;
            
            return (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="w-full border-dashed">
                    <Plus className="h-4 w-4 mr-2" />
                    Add Trade
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-56">
                  {availableTrades.map(trade => (
                    <DropdownMenuItem
                      key={trade.value}
                      onClick={() => {
                        // Migrate existing lineItems into tradeLineItems for current trade before adding new one
                        const currentSection = tradeSections[0];
                        if (currentSection && lineItems.length > 0) {
                          setTradeLineItems(prev => {
                            // Only migrate if the current section doesn't already have items
                            if (prev[currentSection.id] && prev[currentSection.id].length > 0) return prev;
                            return {
                              ...prev,
                              [currentSection.id]: lineItems.map(item => ({
                                ...item,
                                trade_type: item.trade_type || currentSection.tradeType,
                                trade_label: item.trade_label || currentSection.label,
                              })),
                            };
                          });
                        }
                        const newSection = {
                          id: crypto.randomUUID(),
                          tradeType: trade.value,
                          templateId: '',
                          label: trade.label,
                          isCollapsed: false,
                        };
                        setTradeSections(prev => [...prev, newSection]);
                        setTradeLineItems(prev => ({ ...prev, [newSection.id]: [] }));
                      }}
                    >
                      <span className="mr-2">{trade.icon}</span>
                      {trade.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            );
          })()}

          {templates.length === 0 && (
            <div className="text-center py-4 space-y-3">
              <p className="text-sm text-muted-foreground">
                No estimate templates available.
              </p>
              <Button onClick={handleSeedTemplates} disabled={seeding} variant="outline">
                {seeding ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="mr-2 h-4 w-4" />
                )}
                Seed Brand Templates
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Loading Items */}
      {fetchingItems && (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground mr-2" />
          <span className="text-sm text-muted-foreground">Loading template items...</span>
        </div>
      )}

      {/* Supplier Quote Upload — placed just above line items / material totals */}
      {!fetchingItems && shouldShowTemplateContent && (
        <>
          {tradeSections
            .filter((trade) => {
              // Always show uploader when editing an existing estimate (no template
              // selection is required because the estimate already has line items).
              if (isEditingLoadedEstimate || existingEstimateId) return true;
              const hasTemplate = trade.tradeType === 'roofing' ? !!selectedTemplateId : !!trade.templateId;
              return hasTemplate;
            })
            .map((trade) => {
              const currentItems = tradeLineItems[trade.id]
                || (trade.tradeType === 'roofing' ? lineItems : []);
              return (
                <div
                  key={`sq-${trade.id}`}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-md border border-dashed bg-background/60 p-3"
                >
                  <div className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{trade.label}:</span>{' '}
                    Got a supplier quote? Upload the PDF (multi-page supported) to auto-fill material quantities & costs.
                  </div>
                  <SupplierQuoteUploader
                    tradeSectionId={trade.id}
                    tradeType={trade.tradeType}
                    tradeLabel={trade.label}
                    currentItems={currentItems}
                    projectId={null}
                    pipelineEntryId={pipelineEntryId}
                    onItemsUpdated={(merged) => {
                      setTradeLineItems((prev) => ({ ...prev, [trade.id]: merged }));
                      if (trade.tradeType === 'roofing') {
                        setLineItems(merged);
                      }
                    }}
                  />
                </div>
              );
            })}
        </>
      )}

      {/* Sectioned Line Items Table - Only show when template/estimate is selected */}
      {!fetchingItems && shouldShowTemplateContent && (
        <Card>
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-base">
              {selectedTemplate?.name || 'Estimate'} Line Items
            </CardTitle>
            {lineItems.some(item => item.is_override) && (
              <Button variant="ghost" size="sm" onClick={resetToOriginal}>
                <RotateCcw className="h-4 w-4 mr-1" />
                Reset All
              </Button>
            )}
          </CardHeader>
          <CardContent className="p-0">
            <SectionedLineItemsTable
              materialItems={materialItems}
              laborItems={laborItems}
              turnkeyItems={turnkeyItems}
              changeOrderItems={changeOrderItems}
              materialsTotal={breakdown.materialsTotal}
              laborTotal={breakdown.laborTotal}
              onUpdateItem={handleUpdateLineItem}
              onDeleteItem={handleDeleteLineItem}
              onResetItem={handleResetItem}
              onAddItem={handleAddLineItem}
              onAddTradeItem={handleAddTradeLineItem}
              onReorderItems={(reorderedIds) => {
                const itemMap = new Map(lineItems.map(item => [item.id, item]));
                const reordered = reorderedIds
                  .map((id, index) => {
                    const item = itemMap.get(id);
                    if (!item) return null;
                    return { ...item, sort_order: index, is_override: true };
                  })
                  .filter((item): item is NonNullable<typeof item> => item !== null);
                setLineItems(reordered);
              }}
              activeTrades={tradeSections.length > 1 ? tradeSections.map(t => ({ type: t.tradeType, label: t.label })) : undefined}
              editable={true}
              salesTaxEnabled={config.salesTaxEnabled}
              salesTaxRate={config.salesTaxRate}
              salesTaxAmount={breakdown.salesTaxAmount}
              sellingPrice={breakdown.sellingPrice}
              totalWithTax={breakdown.totalWithTax}
              isAddingItem={isAddingItem}
              addingItemType={newItemType}
              addingTradeType={activeAddTradeType || undefined}
              newItem={newItem}
              onNewItemChange={setNewItem}
              onSaveNewItem={handleSaveNewItem}
              onCancelAddItem={handleCancelAddItem}
            />
          </CardContent>
        </Card>
      )}

      {/* Add Line Item Form now renders inline in SectionedLineItemsTable */}

      {/* No Template Selected State */}
      {selectedTemplateId && !fetchingItems && lineItems.length === 0 && !isAddingItem && (
        <Card>
          <CardContent className="py-6 text-center">
            <p className="text-sm text-muted-foreground mb-3">
              This template has no line items configured, or add items manually.
            </p>
            <Button onClick={handleSeedTemplates} disabled={seeding} variant="outline" size="sm">
              {seeding ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="mr-2 h-4 w-4" />
              )}
              Seed Brand Templates
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Add-ons (Cover Page, Fine Print, etc.) are managed in the Preview panel sidebar */}

      {/* Estimate Breakdown Card */}
      {shouldShowTemplateContent && lineItems.length > 0 && (
        <EstimateBreakdownCard
          breakdown={breakdown}
          config={config}
          isFixedPrice={isFixedPrice}
          fixedPrice={fixedPrice}
          onConfigChange={setConfig}
          onFixedPriceChange={setFixedPrice}
          repName={repRates?.repName}
        />
      )}

      {/* Estimate Name and Pricing Tier */}
      {shouldShowTemplateContent && lineItems.length > 0 && (
        <div className="flex gap-4 flex-wrap items-start">
          <div className="space-y-2 flex-1 min-w-[250px]">
            <Label htmlFor="estimate-display-name" className="text-sm font-medium">
              Estimate Name <span className="text-muted-foreground font-normal">(optional)</span>
            </Label>
            <Input
              id="estimate-display-name"
              value={estimateDisplayName}
              onChange={(e) => setEstimateDisplayName(e.target.value)}
              onBlur={() => persistEstimateNaming(estimateDisplayName, estimatePricingTier)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="e.g., Smith Residence - Full Roof Replacement"
            />
            <p className="text-xs text-muted-foreground">
              Leave blank to use auto-generated estimate number
            </p>
          </div>
          <div className="space-y-2 w-[160px]">
            <Label htmlFor="estimate-pricing-tier" className="text-sm font-medium">
              Pricing Tier
            </Label>
            <Select
              value={estimatePricingTier}
              onValueChange={(val) => {
                const tier = val as 'good' | 'better' | 'best' | '';
                setEstimatePricingTier(tier);
                persistEstimateNaming(estimateDisplayName, tier);
              }}
            >
              <SelectTrigger id="estimate-pricing-tier">
                <SelectValue placeholder="Select tier" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="good">Good</SelectItem>
                <SelectItem value="better">Better</SelectItem>
                <SelectItem value="best">Best</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Good/Better/Best
            </p>
          </div>
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex gap-3 pb-8 flex-wrap">
        {shouldShowTemplateContent && (
          <Button
            onClick={handleSaveEstimate}
            disabled={!hasSaveableEstimateContent || saving || creating || savingLineItems}
            className="flex-1 min-w-[140px]"
            title={
              !hasSaveableEstimateContent
                ? 'Select a template or add estimate items to start the estimate'
                : undefined
            }
          >
            {(saving || creating || savingLineItems) ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-2 h-4 w-4" />
            )}
            Save Estimate
          </Button>
        )}
        
        {/* Preview and Export PDF buttons */}
        {shouldShowTemplateContent && lineItems.length > 0 && (
          <>
            <Button
              variant="outline"
              onClick={() => setShowPreviewPanel(true)}
              className="flex-1 min-w-[140px]"
            >
              <Eye className="mr-2 h-4 w-4" />
              Preview
            </Button>
            <Button
              variant="outline"
              onClick={() => setShowExportDialog(true)}
              className="flex-1 min-w-[140px]"
            >
              <Download className="mr-2 h-4 w-4" />
              Export PDF
            </Button>
            <Button
              variant="outline"
              onClick={() => setShowUpdateTemplateDialog(true)}
              className="flex-1 min-w-[140px]"
            >
              <Hammer className="mr-2 h-4 w-4" />
              Update Template
            </Button>
          </>
        )}
      </div>


      {/* PDF Export Dialog */}
      <PDFExportDialog
        open={showExportDialog}
        onOpenChange={setShowExportDialog}
        onExport={handleExportPDF}
        isExporting={isExporting}
        finePrintAvailable={!!finePrintContent}
        finePrintContent={finePrintContent}
      />

      {/* Hidden PDF Document for multi-page capture */}
      {showPDFTemplate && pdfData && (
        <div 
          ref={pdfContainerRef}
          className="fixed top-0 left-0 opacity-0 pointer-events-none z-[-1]"
          style={{ visibility: 'visible' }}
          aria-hidden="true"
        >
          <div id="estimate-pdf-pages">
          <EstimatePDFDocument
            estimateNumber={pdfData.estimateNumber}
            estimateName={pdfData.estimateName}
            customerName={pdfData.customerName}
            customerAddress={pdfData.customerAddress}
            customerPhone={pdfData.customerPhone}
            customerEmail={pdfData.customerEmail}
            companyInfo={pdfData.companyInfo}
            companyLocations={pdfData.companyLocations}
            materialItems={pdfData.materialItems}
            laborItems={pdfData.laborItems}
            turnkeyItems={pdfData.turnkeyItems || []}
            changeOrderItems={pdfData.changeOrderItems || []}
            breakdown={pdfData.breakdown}
            config={pdfData.config}
            finePrintContent={pdfData.finePrintContent}
            warrantyTerms={pdfData.warrantyTerms}
            options={pdfData.options}
            measurementSummary={pdfData.measurementSummary}
            templateAttachments={pdfData.templateAttachments}
          />
          </div>
        </div>
      )}


      {/* Estimate Preview Panel */}
      <EstimatePreviewPanel
        open={showPreviewPanel}
        onOpenChange={setShowPreviewPanel}
        estimateNumber={editingEstimateNumber || `EST-DRAFT-${Date.now().toString(36).slice(-4)}`}
        estimateDisplayName={estimateDisplayName}
        templateName={templates.find(t => t.id === selectedTemplateId)?.name}
        customerName={customerInfo?.name || 'Customer'}
        customerAddress={customerInfo?.address || ''}
        customerPhone={customerInfo?.phone}
        customerEmail={customerInfo?.email}
        companyInfo={companyInfo}
        templateStyle={proposalTemplateStyle}
        materialItems={materialItems}
        laborItems={laborItems}
        turnkeyItems={turnkeyItems}
        changeOrderItems={changeOrderItems}
        breakdown={breakdown}
        config={config}
        finePrintContent={finePrintContent}
        warrantyTerms={warrantyTerms}
        measurementSummary={measurementSummary}
        templateAttachments={templateAttachments}
        estimateId={existingEstimateId || undefined}
        pipelineEntryId={pipelineEntryId || undefined}
        contactId={contactId || undefined}
        tenantId={currentTenantId || undefined}
        userId={currentUserId || undefined}
      />

      {/* Update Template Dialog */}
      <UpdateTemplateDialog
        open={showUpdateTemplateDialog}
        onOpenChange={setShowUpdateTemplateDialog}
        lineItems={lineItems}
      />
    </div>
  );
};
