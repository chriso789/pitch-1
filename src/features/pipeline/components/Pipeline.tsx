// Pipeline board — rebuild 2026-03-27T17:00 — estimate price lookup fix
import React, { useState, useEffect, useCallback } from 'react';
import { canViewAllRecords } from "@/lib/roleUtils";
import { DndContext, DragEndEvent, DragOverlay, DragStartEvent, closestCorners, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { LeadForm } from "@/features/contacts/components/LeadForm";
import { KanbanCard } from './KanbanCard';
import { KanbanColumn } from './KanbanColumn';
import { PipelineSearch } from './PipelineSearch';
import { TransitionReasonDialog } from '@/components/pipeline/TransitionReasonDialog';
import { 
  ArrowRight, 
  DollarSign, 
  Calendar, 
  MapPin, 
  Phone,
  Mail,
  FileText,
  User,
  Home,
  AlertCircle,
  CheckCircle,
  Clock,
  Loader2,
  Filter,
  CalendarDays,
  TrendingUp,
  Plus,
  XCircle,
  Search,
  X,
  CheckSquare,
  Square,
  Building2,
  ChevronDown
} from "lucide-react";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { usePipelineStages } from "@/hooks/usePipelineStages";
import { useToast } from "@/hooks/use-toast";
import { useNavigate } from "react-router-dom";
import { EnhancedLeadCreationDialog } from "@/components/EnhancedLeadCreationDialog";
import { useLocation } from "@/contexts/LocationContext";
import { useUserProfile } from "@/contexts/UserProfileContext";
import { useEffectiveTenantId } from "@/hooks/useEffectiveTenantId";

const Pipeline = () => {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const [pipelineData, setPipelineData] = useState({});
  const [loading, setLoading] = useState(true);
  const [updatingEntry, setUpdatingEntry] = useState(null);
  const [showLeadForm, setShowLeadForm] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [filters, setFilters] = useState({
    salesRep: 'all',
    dateFrom: '',
    dateTo: '',
    sortOrder: 'desc' as 'asc' | 'desc',
    lastTouchedMinDays: '' as string, // days since last note/task created
    timeInStatusMinDays: '' as string, // days in current pipeline stage
    lastEmailMinDays: '' as string, // days since last outbound email (e.g. estimate sent)
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [columnSort, setColumnSort] = useState<Record<string, 'asc' | 'desc' | undefined>>({});
  const [selectedJobs, setSelectedJobs] = useState<string[]>([]);
  const [bulkActionMode, setBulkActionMode] = useState(false);
  const [stageTotals, setStageTotals] = useState({});
  const [salesReps, setSalesReps] = useState([]);
  const [reasonDialogOpen, setReasonDialogOpen] = useState(false);
  const [pendingTransition, setPendingTransition] = useState<{
    entryId: string;
    fromStatus: string;
    toStatus: string;
  } | null>(null);
  const { toast } = useToast();
  const navigate = useNavigate();
  const { currentLocationId, currentLocation } = useLocation();
  
  // Use unified tenant and profile hooks instead of manual lookups
  const { profile } = useUserProfile();
  const effectiveTenantId = useEffectiveTenantId();
  
  const userRole = profile?.role || '';
  const isManager = ['master', 'owner', 'corporate', 'office_admin', 'regional_manager', 'sales_manager'].includes(userRole);

  const { stages: dynamicStages } = usePipelineStages();

  const jobStages = dynamicStages.map(stage => ({
    name: stage.name,
    key: stage.key,
    color: stage.color,
    icon: FileText,
  }));

  // Location indicator badge component
  const LocationIndicator = () => {
    if (!currentLocation) return null;
    return (
      <Badge variant="outline" className="text-sm flex items-center gap-1">
        <Building2 className="h-3 w-3" />
        {currentLocation.name}
      </Badge>
    );
  };

  // Fetch pipeline data when tenant, location, stages, or filters change
  useEffect(() => {
    if (dynamicStages.length > 0 && effectiveTenantId) {
      fetchPipelineData();
    }
  }, [filters, currentLocationId, dynamicStages, effectiveTenantId]);

  // Listen for location changes
  useEffect(() => {
    const handleLocationChange = () => {
      fetchPipelineData();
    };
    
    window.addEventListener('location-changed', handleLocationChange);
    return () => window.removeEventListener('location-changed', handleLocationChange);
  }, []);

  // Set up real-time listener for pipeline_entries changes (debounced)
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    
    // Skip realtime if no tenant resolved yet
    if (!effectiveTenantId) return;
    
    const channel = supabase
      .channel(`pipeline-entries-changes-${effectiveTenantId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'pipeline_entries',
          filter: `tenant_id=eq.${effectiveTenantId}`
        },
        () => {
          // Debounce: batch rapid changes into a single refetch
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            fetchPipelineData();
          }, 500);
        }
      )
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [filters, effectiveTenantId]);

  // fetchUserRole removed — role comes from useUserProfile hook

  // Filter data based on search query
  const filterBySearch = (data: any[]) => {
    if (!searchQuery) return data;
    
    const query = searchQuery.toLowerCase();
    return data.filter(job => {
      const contact = job.contacts;
      const fullName = `${contact?.first_name || ''} ${contact?.last_name || ''}`.toLowerCase();
      const leadName = (job.lead_name || '').toLowerCase();
      const cljNumber = (job.clj_formatted_number || '').toLowerCase();
      const address = `${contact?.address_street || ''} ${contact?.address_city || ''}`.toLowerCase();
      
      return fullName.includes(query) || 
             leadName.includes(query) ||
             cljNumber.includes(query) || 
             address.includes(query);
    });
  };

  const fetchPipelineData = async (attempt = 0) => {
    try {
      setLoading(true);

      // Guard: don't fetch without a resolved tenant
      if (!effectiveTenantId) {
        setLoading(false);
        return;
      }

      // Resolve the signed-in user from the cached session (no extra network
      // round-trip). A transient auth hiccup must not blank the whole board.
      const { data: sessionData } = await supabase.auth.getSession();
      const userId = sessionData?.session?.user?.id || profile?.id || null;
      if (!userId) {
        if (attempt < 3) {
          setTimeout(() => fetchPipelineData(attempt + 1), 600 * (attempt + 1));
          return;
        }
        setLoading(false);
        return;
      }
      const user = { id: userId };

      
      // --- Run reps and pipeline queries in PARALLEL ---
      
      // Build reps query (needs location assignments first if location is set)
      const fetchReps = async () => {
        let repsQuery = supabase
          .from('profiles')
          .select('id, first_name, last_name, role, tenant_id')
          .eq('tenant_id', effectiveTenantId)
          .in('role', ['project_manager', 'sales_manager', 'regional_manager', 'office_admin', 'corporate', 'owner'])
          .eq('is_active', true);
        
        if (currentLocationId) {
          const { data: locationAssignments } = await supabase
            .from('user_location_assignments')
            .select('user_id')
            .eq('location_id', currentLocationId)
            .eq('is_active', true);
          
          if (locationAssignments && locationAssignments.length > 0) {
            repsQuery = repsQuery.in('id', locationAssignments.map(a => a.user_id));
          }
        }
        
        return repsQuery;
      };
      
      // Build pipeline query
      const fetchPipeline = () => {
        let query = supabase
          .from('pipeline_entries')
          .select(`
            *,
            contacts (
              first_name,
              last_name,
              email,
              phone,
              address_street,
              address_city,
              address_state,
              address_zip
            ),
            profiles!pipeline_entries_assigned_to_fkey (
              id,
              first_name,
              last_name
            )
          `)
          .eq('is_deleted', false)
          .is('archived_at', null)
          .eq('tenant_id', effectiveTenantId);

        if (currentLocationId) {
          query = query.eq('location_id', currentLocationId);
        }
        if (filters.dateFrom) {
          query = query.gte('created_at', filters.dateFrom);
        }
        if (filters.dateTo) {
          query = query.lte('created_at', filters.dateTo + 'T23:59:59');
        }

        // Sales reps only see pipeline entries assigned to them or created by them
        if (userRole && !canViewAllRecords(userRole)) {
          query = query.or(`assigned_to.eq.${user.id},created_by.eq.${user.id}`);
        }

        return query.order('created_at', { ascending: filters.sortOrder === 'asc' });
      };
      
      // Execute both in parallel (locations come from LocationContext now)
      const [repsResult, pipelineResult] = await Promise.all([
        fetchReps(),
        fetchPipeline(),
      ]);
      
      // Process reps
      if (repsResult.data) {
        const filteredReps = repsResult.data.filter(rep => {
          if (rep.role === 'master') return rep.tenant_id === effectiveTenantId;
          return true;
        });
        setSalesReps(filteredReps.map(rep => ({
          id: rep.id,
          name: `${rep.first_name} ${rep.last_name}`
        })));
      }
      
      // Process pipeline
      const { data, error } = pipelineResult;

      if (error) {
        console.error('Error fetching pipeline data:', error);
        if (attempt < 3) {
          setTimeout(() => fetchPipelineData(attempt + 1), 800 * (attempt + 1));
          return;
        }
        toast({
          title: "Couldn't load the pipeline",
          description: "Connection issue — retrying didn't help. Try Refresh in a moment.",
          variant: "destructive",
        });
        return;
      }


      // Filter data based on sales rep
      let filteredData = data || [];
      
      if (filters.salesRep && filters.salesRep !== 'all') {
        if (filters.salesRep === 'unassigned') {
          // Show only unassigned entries
          filteredData = filteredData.filter(entry => !entry.assigned_to);
        } else {
          // Show entries assigned to specific rep
          filteredData = filteredData.filter(entry => entry.assigned_to === filters.salesRep);
        }
      }
      // If 'all' is selected, include both assigned and unassigned entries (no filter)

      // Extract unique sales reps for filter options
      const uniqueRepsMap = new Map();
      let hasUnassigned = false;
      
      filteredData.forEach(entry => {
        if (entry.profiles) {
          uniqueRepsMap.set(entry.profiles.id, {
            id: entry.profiles.id,
            name: `${entry.profiles.first_name} ${entry.profiles.last_name}`
          });
        } else if (!entry.assigned_to) {
          hasUnassigned = true;
        }
      });
      
      // Note: salesReps and locations are loaded separately above, not derived from pipeline data

      // Batch-fetch selling prices from enhanced_estimates by pipeline_entry_id
      const entryIds = filteredData.map(entry => entry.id).filter(Boolean);
      const contactIds = Array.from(new Set(filteredData.map(e => e.contact_id).filter(Boolean)));

      // ----- Activity-based filters: last note/task, last outbound email -----
      const lastTouchedMap = new Map<string, number>(); // entryId -> ms timestamp
      const lastEmailMap = new Map<string, number>(); // contactId -> ms timestamp

      if (entryIds.length > 0) {
        const [notesRes, tasksRes] = await Promise.all([
          supabase
            .from('internal_notes')
            .select('pipeline_entry_id, created_at')
            .in('pipeline_entry_id', entryIds),
          supabase
            .from('tasks')
            .select('pipeline_entry_id, created_at')
            .in('pipeline_entry_id', entryIds),
        ]);
        const accumulate = (rows: any[] | null) => {
          (rows || []).forEach((r: any) => {
            if (!r.pipeline_entry_id || !r.created_at) return;
            const t = new Date(r.created_at).getTime();
            const prev = lastTouchedMap.get(r.pipeline_entry_id) || 0;
            if (t > prev) lastTouchedMap.set(r.pipeline_entry_id, t);
          });
        };
        accumulate(notesRes.data);
        accumulate(tasksRes.data);
      }

      if (contactIds.length > 0) {
        const { data: emailRows } = await supabase
          .from('communication_history')
          .select('contact_id, created_at')
          .in('contact_id', contactIds)
          .eq('communication_type', 'email')
          .eq('direction', 'outbound');
        (emailRows || []).forEach((r: any) => {
          if (!r.contact_id || !r.created_at) return;
          const t = new Date(r.created_at).getTime();
          const prev = lastEmailMap.get(r.contact_id) || 0;
          if (t > prev) lastEmailMap.set(r.contact_id, t);
        });
      }

      const now = Date.now();
      const daysAgo = (ms: number) => Math.floor((now - ms) / 86400000);
      const minTouched = filters.lastTouchedMinDays ? Number(filters.lastTouchedMinDays) : null;
      const minInStatus = filters.timeInStatusMinDays ? Number(filters.timeInStatusMinDays) : null;
      const minEmail = filters.lastEmailMinDays ? Number(filters.lastEmailMinDays) : null;

      if (minTouched !== null || minInStatus !== null || minEmail !== null) {
        filteredData = filteredData.filter((entry: any) => {
          // Last touched (note/task) — never touched counts as Infinity days
          if (minTouched !== null) {
            const ts = lastTouchedMap.get(entry.id);
            const days = ts ? daysAgo(ts) : Infinity;
            if (days < minTouched) return false;
          }
          // Time in status
          if (minInStatus !== null) {
            const stageTs = entry.status_entered_at || entry.updated_at || entry.created_at;
            const days = stageTs ? daysAgo(new Date(stageTs).getTime()) : Infinity;
            if (days < minInStatus) return false;
          }
          // Last outbound email
          if (minEmail !== null) {
            const ts = lastEmailMap.get(entry.contact_id);
            const days = ts ? daysAgo(ts) : Infinity;
            if (days < minEmail) return false;
          }
          return true;
        });
      }

      
      const estimatePriceMap = new Map<string, number>();
      if (entryIds.length > 0) {
        const { data: estimates } = await supabase
          .from('enhanced_estimates')
          .select('id, pipeline_entry_id, selling_price')
          .in('pipeline_entry_id', entryIds);
        
        // Group by pipeline_entry_id
        const grouped = new Map<string, any[]>();
        (estimates || []).forEach((est: any) => {
          if (est.pipeline_entry_id) {
            const list = grouped.get(est.pipeline_entry_id) || [];
            list.push({ ...est, selling_price: Number(est.selling_price) || 0 });
            grouped.set(est.pipeline_entry_id, list);
          }
        });
        // Resolve per entry: selected estimate (if >0) → highest non-zero → 0 (estimated_value fallback applied below)
        grouped.forEach((list, pipelineEntryId) => {
          const entry = filteredData.find(e => e.id === pipelineEntryId);
          const meta = (entry?.metadata as any) || {};
          const selectedId = meta.selected_estimate_id ?? meta.enhanced_estimate_id;
          let value = 0;
          if (selectedId) {
            const sel = list.find(e => e.id === selectedId);
            if (sel && sel.selling_price > 0) value = sel.selling_price;
          }
          if (!value) {
            const best = list
              .filter(e => e.selling_price > 0)
              .sort((a, b) => b.selling_price - a.selling_price)[0];
            if (best) value = best.selling_price;
          }
          if (value > 0) estimatePriceMap.set(pipelineEntryId, value);
        });
      }

      // Resolve a single value per entry: estimate price → estimated_value fallback
      const entryValue = (entry: any): number => {
        const fromEstimate = estimatePriceMap.get(entry.id) || 0;
        if (fromEstimate > 0) return fromEstimate;
        const ev = Number(entry.estimated_value) || 0;
        return ev > 0 ? ev : 0;
      };

      // Group data by status and calculate stage totals
      const groupedData = {};
      const totals = {};
      
      // Initialize all stages with empty arrays to ensure they always show
      jobStages.forEach(stage => {
        const stageEntries = filterBySearch(filteredData.filter(entry => entry.status === stage.key));
        groupedData[stage.key] = stageEntries;
        
        // Calculate total estimate value for this stage
        const stageTotal = stageEntries.reduce((sum, entry) => sum + entryValue(entry), 0);
        totals[stage.key] = stageTotal;
      });

      // Handle orphaned entries (status doesn't match any stage key)
      const allStageKeys = jobStages.map(s => s.key);
      const orphaned = filteredData.filter(e => !allStageKeys.includes(e.status));
      if (orphaned.length > 0 && jobStages.length > 0) {
        const firstKey = jobStages[0].key;
        const orphanedFiltered = filterBySearch(orphaned);
        groupedData[firstKey] = [...(groupedData[firstKey] || []), ...orphanedFiltered];
        const orphanedTotal = orphanedFiltered.reduce((sum, entry) => sum + entryValue(entry), 0);
        totals[firstKey] = (totals[firstKey] || 0) + orphanedTotal;
      }

      setPipelineData(groupedData);
      setStageTotals(totals);
    } catch (error) {
      console.error('Error in fetchPipelineData:', error);
      if (attempt < 3) {
        setTimeout(() => fetchPipelineData(attempt + 1), 800 * (attempt + 1));
        return;
      }
      toast({
        title: "Couldn't load the pipeline",
        description: "Connection issue — try Refresh in a moment.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }

  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(event.active.id as string);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveId(null);

    if (!over || active.id === over.id) return;

    const entryId = active.id as string;
    let newStatus = over.id as string;

    // VALIDATION: Check if over.id is a valid stage key
    const validStageKeys = jobStages.map(s => s.key);
    
    if (!validStageKeys.includes(newStatus)) {
      // over.id is not a stage key, it's a card ID - find which column it belongs to
      let foundStageKey: string | null = null;
      
      for (const [stageKey, entries] of Object.entries(pipelineData)) {
        const entryArray = Array.isArray(entries) ? entries : [];
        if (entryArray.some((e: any) => e.id === newStatus)) {
          foundStageKey = stageKey;
          break;
        }
      }
      
      if (!foundStageKey) {
        console.error('Could not determine target column for drop');
        toast({
          title: "Error",
          description: "Could not determine where to move the item",
          variant: "destructive",
        });
        return;
      }
      
      newStatus = foundStageKey;
    }

    // Find the entry being moved
    let movedEntry: any = null;
    let fromStatus = '';

    for (const [status, entries] of Object.entries(pipelineData)) {
      const entryArray = Array.isArray(entries) ? entries : [];
      const entry = entryArray.find((e: any) => e.id === entryId);
      if (entry) {
        movedEntry = entry;
        fromStatus = status;
        break;
      }
    }

    if (!movedEntry) return;

    // Store original state for potential revert
    const originalPipelineData = { ...pipelineData };
    const originalFromArray = Array.isArray(pipelineData[fromStatus]) ? [...pipelineData[fromStatus]] : [];
    const originalToArray = Array.isArray(pipelineData[newStatus]) ? [...pipelineData[newStatus]] : [];

    // Optimistically update UI
    const newPipelineData = { ...pipelineData };
    const fromArray = Array.isArray(newPipelineData[fromStatus]) ? newPipelineData[fromStatus] : [];
    const toArray = Array.isArray(newPipelineData[newStatus]) ? newPipelineData[newStatus] : [];
    newPipelineData[fromStatus] = fromArray.filter((e: any) => e.id !== entryId);
    newPipelineData[newStatus] = [...toArray, { ...movedEntry, status: newStatus }];
    setPipelineData(newPipelineData);

    try {
      const { data, error } = await supabase.functions.invoke('pipeline-drag-handler', {
        body: {
          pipelineEntryId: entryId,
          newStatus: newStatus,
          fromStatus: fromStatus
        }
      });

      if (error) {
        throw error;
      }

      // Check if reason is required
      if (data?.requiresReason) {
        // Revert optimistic update using original state
        const revertedData = { ...originalPipelineData };
        revertedData[fromStatus] = originalFromArray;
        revertedData[newStatus] = originalToArray;
        setPipelineData(revertedData);

        // Open reason dialog
        setPendingTransition({
          entryId: entryId,
          fromStatus: fromStatus,
          toStatus: newStatus,
        });
        setReasonDialogOpen(true);
        return;
      }

      if (data.error) {
        // Revert optimistic update using original state
        const revertedData = { ...originalPipelineData };
        revertedData[fromStatus] = originalFromArray;
        revertedData[newStatus] = originalToArray;
        setPipelineData(revertedData);

        toast({
          title: "Access Denied",
          description: data.message || data.error,
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Success",
        description: data.message || "Job moved successfully",
      });

      if (data.isBackward) {
        toast({
          title: "Backward Transition",
          description: "This backward transition has been logged for review",
          variant: "default",
        });
      }

      // Refresh data to ensure consistency
      await fetchPipelineData();

    } catch (error) {
      console.error('Error moving pipeline entry:', error);
      
      // Revert optimistic update using original state
      const revertedData = { ...originalPipelineData };
      revertedData[fromStatus] = originalFromArray;
      revertedData[newStatus] = originalToArray;
      setPipelineData(revertedData);

      toast({
        title: "Error",
        description: "Failed to move job",
        variant: "destructive",
      });
    }
  };

  const handleReasonConfirm = async (reason: string) => {
    if (!pendingTransition) return;

    const { entryId, fromStatus, toStatus } = pendingTransition;

    // Find the entry being moved
    let movedEntry: any = null;
    for (const [status, entries] of Object.entries(pipelineData)) {
      const entryArray = Array.isArray(entries) ? entries : [];
      const entry = entryArray.find((e: any) => e.id === entryId);
      if (entry) {
        movedEntry = entry;
        break;
      }
    }

    if (!movedEntry) return;

    // Optimistically update UI
    const newPipelineData = { ...pipelineData };
    const fromArray = Array.isArray(newPipelineData[fromStatus]) ? newPipelineData[fromStatus] : [];
    const toArray = Array.isArray(newPipelineData[toStatus]) ? newPipelineData[toStatus] : [];
    newPipelineData[fromStatus] = fromArray.filter((e: any) => e.id !== entryId);
    newPipelineData[toStatus] = [...toArray, { ...movedEntry, status: toStatus }];
    setPipelineData(newPipelineData);

    try {
      const { data, error } = await supabase.functions.invoke('pipeline-drag-handler', {
        body: {
          pipelineEntryId: entryId,
          newStatus: toStatus,
          fromStatus: fromStatus,
          reason: reason
        }
      });

      if (error) {
        throw error;
      }

      if (data.error) {
        // Revert optimistic update
        const revertedData = { ...pipelineData };
        const revertFromArray = Array.isArray(revertedData[toStatus]) ? revertedData[toStatus] : [];
        const revertToArray = Array.isArray(revertedData[fromStatus]) ? revertedData[fromStatus] : [];
        revertedData[toStatus] = revertFromArray.filter((e: any) => e.id !== entryId);
        revertedData[fromStatus] = [...revertToArray, movedEntry];
        setPipelineData(revertedData);

        toast({
          title: "Error",
          description: data.message || data.error,
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Success",
        description: data.message || "Status updated successfully with reason",
      });

      if (data.isBackward) {
        toast({
          title: "Backward Transition",
          description: "This backward transition has been logged for review",
          variant: "default",
        });
      }

      // Refresh data to ensure consistency
      await fetchPipelineData();

    } catch (error) {
      console.error('Error moving pipeline entry with reason:', error);
      
      // Revert optimistic update
      const revertedData = { ...pipelineData };
      const revertFromArray = Array.isArray(revertedData[toStatus]) ? revertedData[toStatus] : [];
      const revertToArray = Array.isArray(revertedData[fromStatus]) ? revertedData[fromStatus] : [];
      revertedData[toStatus] = revertFromArray.filter((e: any) => e.id !== entryId);
      revertedData[fromStatus] = [...revertToArray, movedEntry];
      setPipelineData(revertedData);

      toast({
        title: "Error",
        description: "Failed to move job",
        variant: "destructive",
      });
    } finally {
      // Clear pending transition
      setPendingTransition(null);
    }
  };

  const handleDeleteEntry = async (entryId: string) => {
    try {
      const { error } = await supabase.functions.invoke('delete-pipeline-entry', {
        body: { 
          entryId,
          entryType: 'pipeline_entry'
        }
      });

      if (error) {
        console.error('Delete error:', error);
        toast({
          title: "Error",
          description: error.message || "Failed to delete pipeline entry",
          variant: "destructive",
        });
        throw error;
      }

      toast({
        title: "Success",
        description: "Pipeline entry deleted successfully",
      });

      // Refresh pipeline data
      await fetchPipelineData();
    } catch (error) {
      console.error('Error deleting pipeline entry:', error);
      toast({
        title: "Error",
        description: "Failed to delete pipeline entry",
        variant: "destructive",
      });
      throw error;
    }
  };

  const handleStatusChange = async (entryId: string, newStatus: string) => {
    try {
      setUpdatingEntry(entryId);
      
      const { data, error } = await supabase.functions.invoke('pipeline-drag-handler', {
        body: { 
          pipelineEntryId: entryId, 
          newStatus: newStatus,
          fromStatus: null // Will be determined by the function
        }
      });

      if (error) {
        toast({
          title: "Error",
          description: "Failed to update status",
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Success",
        description: data.message || "Status updated successfully",
      });

      // Refresh pipeline data
      fetchPipelineData();
    } catch (error) {
      console.error('Error updating status:', error);
      toast({
        title: "Error", 
        description: "Failed to update status",
        variant: "destructive",
      });
    } finally {
      setUpdatingEntry(null);
    }
  };

  const formatCurrency = (amount) => {
    if (!amount) return '$0';
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount);
  };

  const formatAddress = (contact) => {
    if (!contact) return 'No address';
    return `${contact.address_street}, ${contact.address_city}, ${contact.address_state} ${contact.address_zip}`;
  };

  const formatName = (contact) => {
    if (!contact) return 'Unknown';
    return `${contact.first_name} ${contact.last_name}`;
  };

  const getNextStatus = (currentStatus) => {
    const statusFlow = {
      'scheduled': 'materials_ordered',
      'materials_ordered': 'in_progress', 
      'in_progress': 'quality_check',
      'quality_check': 'completed',
      'completed': 'invoiced',
      'invoiced': 'closed',
      'closed': null
    };
    return statusFlow[currentStatus];
  };

  const getPriorityColor = (priority: string) => {
    switch (priority?.toLowerCase()) {
      case "high": return "bg-destructive text-destructive-foreground";
      case "medium": return "bg-warning text-warning-foreground"; 
      case "low": return "bg-muted text-muted-foreground";
      default: return "bg-muted text-muted-foreground";
    }
  };

  const renderStageCard = (item: any, stage: string) => {
    const contact = item.contacts;
    const project = item.projects;
    const nextStatus = getNextStatus(item.status);
    
    // Navigate to job details since these are jobs
    const handleViewClick = () => {
      navigate(`/job/${item.id}`);
    };
    
    return (
      <Card key={item.id} className="shadow-soft border-0 hover:shadow-medium transition-smooth">
        <CardContent className="p-4">
          <div className="flex items-start justify-between mb-3">
            <div>
              <span className="font-mono text-sm text-muted-foreground">
                {item.job_number || project?.project_number || `JOB-${item.id.slice(-4)}`}
              </span>
              <h3 className="font-semibold">{formatName(contact)}</h3>
            </div>
            {item.priority && (
              <Badge className={getPriorityColor(item.priority)}>
                {item.priority}
              </Badge>
            )}
          </div>
          
          <div className="space-y-2 text-sm">
            <div className="flex items-center gap-2 text-muted-foreground">
              <MapPin className="h-4 w-4" />
              <span>{formatAddress(contact)}</span>
            </div>
            
            {contact?.phone && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Phone className="h-4 w-4" />
                <span>{contact.phone}</span>
              </div>
            )}
            
            <div className="flex items-center gap-2 text-primary font-medium">
              <Home className="h-4 w-4" />
              <span>{item.name || 'Job'}</span>
            </div>
            
            <div className="flex items-center gap-2 text-muted-foreground">
              <FileText className="h-4 w-4" />
              <span>{item.description || 'No description'}</span>
            </div>

            {/* Stage-specific information */}
            {stage === "scheduled" && (
              <div className="mt-3 pt-3 border-t">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>Ready to start</span>
                  <span>Created: {new Date(item.created_at).toLocaleDateString()}</span>
                </div>
              </div>
            )}

            {stage === "materials_ordered" && (
              <div className="mt-3 pt-3 border-t">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>Materials on order</span>
                  <span>Waiting for delivery</span>
                </div>
              </div>
            )}

            {stage === "in_progress" && (
              <div className="mt-3 pt-3 border-t">
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2 h-2 bg-orange-500 rounded-full animate-pulse"></div>
                  <span className="text-orange-700 font-medium">Work in Progress</span>
                </div>
              </div>
            )}

            {stage === "quality_check" && (
              <div className="mt-3 pt-3 border-t">
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2 h-2 bg-purple-500 rounded-full animate-pulse"></div>
                  <span className="text-purple-700 font-medium">Quality Review</span>
                </div>
              </div>
            )}

            {stage === "completed" && (
              <div className="mt-3 pt-3 border-t">
                <div className="text-xs text-green-700 font-medium">
                  Work Completed - Ready for Invoicing
                </div>
              </div>
            )}

            {stage === "invoiced" && (
              <div className="mt-3 pt-3 border-t">
                <div className="text-xs text-emerald-700 font-medium">
                  Invoice Sent - Awaiting Payment
                </div>
              </div>
            )}

            {stage === "closed" && (
              <div className="mt-3 pt-3 border-t">
                <div className="text-xs text-gray-700 font-medium">
                  Job Complete
                </div>
              </div>
            )}
          </div>

          <div className="flex gap-2 mt-4">
            <Button 
              size="sm" 
              variant="outline" 
              className="flex-1"
              onClick={handleViewClick}
            >
              <FileText className="h-4 w-4 mr-1" />
              View
            </Button>
            {stage === "hold_manager_review" ? (
              <Button 
                size="sm" 
                variant="outline"
                className="flex-1 text-orange-700 border-orange-200 hover:bg-orange-50"
                disabled
              >
                <Clock className="h-4 w-4 mr-1" />
                On Hold
              </Button>
            ) : nextStatus && (
              <Button 
                size="sm" 
                className="flex-1"
                onClick={() => handleStatusChange(item.id, nextStatus)}
                disabled={updatingEntry === item.id}
              >
                {updatingEntry === item.id ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <ArrowRight className="h-4 w-4 mr-1" />
                )}
                Advance
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    );
  };

  // Transform pipeline entry to match KanbanCard interface
  // Bulk action handlers
  const toggleJobSelection = (jobId: string) => {
    setSelectedJobs(prev => 
      prev.includes(jobId) 
        ? prev.filter(id => id !== jobId)
        : [...prev, jobId]
    );
  };

  const selectAllInStage = (stage: string) => {
    const stageJobs = pipelineData[stage] || [];
    const stageIds = stageJobs.map((job: any) => job.id);
    setSelectedJobs(prev => [...new Set([...prev, ...stageIds])]);
  };

  const clearSelection = () => {
    setSelectedJobs([]);
    setBulkActionMode(false);
  };

  const handleBulkAssign = async (userId: string) => {
    try {
      const { error } = await supabase
        .from('pipeline_entries')
        .update({ assigned_to: userId })
        .in('id', selectedJobs);

      if (error) throw error;

      toast({
        title: "Success",
        description: `${selectedJobs.length} jobs assigned successfully`,
      });

      clearSelection();
      fetchPipelineData();
    } catch (error) {
      console.error('Error in bulk assign:', error);
      toast({
        title: "Error",
        description: "Failed to assign jobs",
        variant: "destructive",
      });
    }
  };

  const handleBulkStatusChange = async (newStatus: string) => {
    try {
      const { error } = await supabase
        .from('pipeline_entries')
        .update({ status: newStatus as any })
        .in('id', selectedJobs);

      if (error) throw error;

      toast({
        title: "Success",
        description: `${selectedJobs.length} jobs moved to ${newStatus}`,
      });

      clearSelection();
      fetchPipelineData();
    } catch (error) {
      console.error('Error in bulk status change:', error);
      toast({
        title: "Error",
        description: "Failed to update job statuses",
        variant: "destructive",
      });
    }
  };

  const transformToKanbanEntry = (pipelineEntry: any) => {
    const contact = pipelineEntry.contacts;
    const estimate = pipelineEntry.estimates?.[0];
    
    return {
      id: pipelineEntry.id,
      clj_formatted_number: pipelineEntry.clj_formatted_number || `CLJ-${pipelineEntry.id.slice(-4)}`,
      status: pipelineEntry.status,
      created_at: pipelineEntry.created_at || new Date().toISOString(),
      updated_at: pipelineEntry.updated_at || pipelineEntry.created_at || new Date().toISOString(),
      contact_id: pipelineEntry.contact_id,
      assigned_to: pipelineEntry.assigned_to,
      lead_name: pipelineEntry.lead_name,
      contacts: {
        id: contact?.id || pipelineEntry.contact_id,
        contact_number: pipelineEntry.contact_number || `C-${pipelineEntry.id.slice(-4)}`,
        first_name: contact?.first_name || '',
        last_name: contact?.last_name || '',
        email: contact?.email || '',
        phone: contact?.phone || '',
        address_street: contact?.address_street || '',
        address_city: contact?.address_city || '',
        address_state: contact?.address_state || '',
        address_zip: contact?.address_zip || ''
      },
      project: pipelineEntry.status === 'project' && pipelineEntry.project ? {
        id: pipelineEntry.project.id,
        project_number: pipelineEntry.project.project_number
      } : undefined
    };
  };

  const [filtersOpen, setFiltersOpen] = useState(false);
  const hasActiveFilters = filters.salesRep !== 'all' || filters.dateFrom || filters.dateTo || filters.sortOrder !== 'desc' || !!filters.lastTouchedMinDays || !!filters.timeInStatusMinDays || !!filters.lastEmailMinDays;

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl sm:text-3xl font-bold gradient-primary bg-clip-text text-transparent">
              Job Pipeline
            </h1>
            {currentLocation && (
              <Badge variant="outline" className="flex items-center gap-1 text-[11px] sm:text-xs">
                <Building2 className="h-3 w-3" />
                {currentLocation.name}
              </Badge>
            )}
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground hidden sm:block">
            Track and manage jobs through their lifecycle
          </p>
        </div>
        <div className="flex gap-1.5 sm:gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate('/job-analytics')}
            className="h-8 px-2 sm:px-3 text-xs sm:text-sm"
          >
            <TrendingUp className="h-3.5 w-3.5 sm:mr-2" />
            <span className="hidden sm:inline">View Analytics</span>
          </Button>
          <EnhancedLeadCreationDialog 
            onLeadCreated={() => {
              fetchPipelineData();
              toast({
                title: "Success",
                description: "Lead created successfully"
              });
            }}
          />
        </div>
      </div>

      {/* Filters - Collapsible on mobile */}
      <Card className="shadow-soft border-0">
        <CardContent className="p-3 sm:p-4">
          {/* Mobile: toggle button */}
          <div className="sm:hidden">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-between h-8 text-xs"
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              <span className="flex items-center gap-1.5">
                <Filter className="h-3.5 w-3.5" />
                Filters
                {hasActiveFilters && (
                  <Badge variant="secondary" className="h-4 px-1 text-[10px]">Active</Badge>
                )}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${filtersOpen ? 'rotate-180' : ''}`} />
            </Button>
          </div>

          {/* Filter fields - always visible on desktop, collapsible on mobile */}
          <div className={`${filtersOpen ? 'mt-3' : 'hidden'} sm:block`}>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4">
              <div>
                <label className="text-[11px] sm:text-sm font-medium mb-1 block text-muted-foreground">Sales Rep</label>
                <Select value={filters.salesRep} onValueChange={(value) => setFilters(prev => ({ ...prev, salesRep: value }))}>
                  <SelectTrigger className="h-8 sm:h-9 text-xs sm:text-sm">
                    <SelectValue placeholder="All Reps" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Reps</SelectItem>
                    {salesReps.map(rep => (
                      <SelectItem key={rep.id} value={rep.id}>{rep.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              
              <div>
                <label className="text-[11px] sm:text-sm font-medium mb-1 block text-muted-foreground">Date From</label>
                <Input
                  type="date"
                  value={filters.dateFrom}
                  onChange={(e) => setFilters(prev => ({ ...prev, dateFrom: e.target.value }))}
                  className="h-8 sm:h-9 text-xs sm:text-sm"
                />
              </div>
              
              <div>
                <label className="text-[11px] sm:text-sm font-medium mb-1 block text-muted-foreground">Date To</label>
                <Input
                  type="date"
                  value={filters.dateTo}
                  onChange={(e) => setFilters(prev => ({ ...prev, dateTo: e.target.value }))}
                  className="h-8 sm:h-9 text-xs sm:text-sm"
                />
              </div>

              <div>
                <label className="text-[11px] sm:text-sm font-medium mb-1 block text-muted-foreground">Sort Order</label>
                <Select value={filters.sortOrder} onValueChange={(value: 'asc' | 'desc') => setFilters(prev => ({ ...prev, sortOrder: value }))}>
                  <SelectTrigger className="h-8 sm:h-9 text-xs sm:text-sm">
                    <SelectValue placeholder="Sort order" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="desc">Newest First</SelectItem>
                    <SelectItem value="asc">Oldest First</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Activity-based filters */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-4 mt-2 sm:mt-3">
              <div>
                <label className="text-[11px] sm:text-sm font-medium mb-1 block text-muted-foreground">
                  Last touched ≥ (days)
                </label>
                <Input
                  type="number"
                  min={0}
                  placeholder="e.g. 7"
                  value={filters.lastTouchedMinDays}
                  onChange={(e) => setFilters(prev => ({ ...prev, lastTouchedMinDays: e.target.value }))}
                  className="h-8 sm:h-9 text-xs sm:text-sm"
                />
              </div>
              <div>
                <label className="text-[11px] sm:text-sm font-medium mb-1 block text-muted-foreground">
                  Time in status ≥ (days)
                </label>
                <Input
                  type="number"
                  min={0}
                  placeholder="e.g. 14"
                  value={filters.timeInStatusMinDays}
                  onChange={(e) => setFilters(prev => ({ ...prev, timeInStatusMinDays: e.target.value }))}
                  className="h-8 sm:h-9 text-xs sm:text-sm"
                />
              </div>
              <div>
                <label className="text-[11px] sm:text-sm font-medium mb-1 block text-muted-foreground">
                  Estimate sent ≥ (days)
                </label>
                <Input
                  type="number"
                  min={0}
                  placeholder="e.g. 5"
                  value={filters.lastEmailMinDays}
                  onChange={(e) => setFilters(prev => ({ ...prev, lastEmailMinDays: e.target.value }))}
                  className="h-8 sm:h-9 text-xs sm:text-sm"
                />
              </div>
            </div>

            {hasActiveFilters && (
              <div className="mt-2 sm:mt-4">
                <Button 
                  variant="outline" 
                  size="sm" 
                  className="h-7 text-xs"
                  onClick={() => setFilters({ salesRep: 'all', dateFrom: '', dateTo: '', sortOrder: 'desc', lastTouchedMinDays: '', timeInStatusMinDays: '', lastEmailMinDays: '' })}
                >
                  <Filter className="h-3 w-3 mr-1.5" />
                  Clear Filters
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Search and Bulk Actions */}
      <Card className="shadow-soft border-0">
        <CardContent className="p-4">
          <div className="flex flex-col sm:flex-row gap-4 items-center justify-between">
            <PipelineSearch
              pipelineData={pipelineData}
              jobStages={jobStages}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
            />
            
            <div className="flex gap-2 w-full sm:w-auto">
              <Button
                variant={bulkActionMode ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setBulkActionMode(!bulkActionMode);
                  if (bulkActionMode) clearSelection();
                }}
              >
                {bulkActionMode ? <CheckSquare className="h-4 w-4 mr-2" /> : <Square className="h-4 w-4 mr-2" />}
                Select Jobs
              </Button>
            </div>
          </div>

          {/* Bulk Actions Bar */}
          {bulkActionMode && selectedJobs.length > 0 && (
            <div className="mt-4 p-3 bg-primary/10 rounded-lg flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Badge variant="secondary">{selectedJobs.length} selected</Badge>
                <Button variant="ghost" size="sm" onClick={clearSelection}>
                  <X className="h-4 w-4 mr-1" />
                  Clear
                </Button>
              </div>
              
              <div className="flex gap-2">
                <Select onValueChange={handleBulkAssign}>
                  <SelectTrigger className="w-[180px]">
                    <SelectValue placeholder="Assign to..." />
                  </SelectTrigger>
                  <SelectContent>
                    {salesReps.map(rep => (
                      <SelectItem key={rep.id} value={rep.id}>{rep.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                
                <Select onValueChange={handleBulkStatusChange}>
                  <SelectTrigger className="w-[180px]">
                    <SelectValue placeholder="Move to..." />
                  </SelectTrigger>
                  <SelectContent>
                    {jobStages.map(stage => (
                      <SelectItem key={stage.key} value={stage.key}>{stage.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {(loading || !effectiveTenantId) ? (
        <div className="flex items-center justify-center h-64">
          <Loader2 className="h-8 w-8 animate-spin" />
          <span className="ml-2">
            {!effectiveTenantId ? 'Resolving company context...' : 'Loading pipeline data...'}
          </span>
        </div>
      ) : Object.values(pipelineData).every((arr: any) => arr.length === 0) ? (
        <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
          <AlertCircle className="h-12 w-12 mb-4 opacity-50" />
          <p className="text-lg font-medium">No pipeline entries found</p>
          <p className="text-sm mt-1">
            {currentLocation ? `Showing results for ${currentLocation.name}` : 'No location filter applied'}
          </p>
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCorners}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <ScrollArea className="w-full">
            <div className="flex gap-6 pb-4 min-w-max">
              {jobStages.map((stage) => {
                const rawEntries = pipelineData[stage.key] || [];
                const sortDir = columnSort[stage.key];
                const nowMs = Date.now();
                const daysInStatus = (e: any) => {
                  const ts = e.status_entered_at || e.updated_at || e.created_at;
                  if (!ts) return -1;
                  return Math.floor((nowMs - new Date(ts).getTime()) / 86400000);
                };
                const sortedRaw = sortDir
                  ? [...rawEntries].sort((a: any, b: any) => {
                      const da = daysInStatus(a);
                      const db = daysInStatus(b);
                      return sortDir === 'asc' ? da - db : db - da;
                    })
                  : rawEntries;
                const stageEntries = sortedRaw.map(transformToKanbanEntry);

                return (
                  <div key={stage.key} className="min-w-[160px]">
                    <KanbanColumn
                      id={stage.key}
                      title={stage.name}
                      color={stage.color}
                      icon={stage.icon}
                      count={rawEntries.length}
                      sortDir={sortDir}
                      onToggleSort={() => setColumnSort(prev => {
                        const cur = prev[stage.key];
                        const next = cur === 'desc' ? 'asc' : cur === 'asc' ? undefined : 'desc';
                        return { ...prev, [stage.key]: next };
                      })}
                      total={formatCurrency(stageTotals[stage.key] || 0)}
                      items={stageEntries.map(entry => entry.id)}
                    >
                        {/* Bulk selection checkbox for stage */}
                        {bulkActionMode && stageEntries.length > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="w-full mb-2"
                            onClick={() => selectAllInStage(stage.key)}
                          >
                            <CheckSquare className="h-4 w-4 mr-2" />
                            Select All in {stage.name}
                          </Button>
                        )}
                        
                        {stageEntries.map((entry) => (
                          <div key={entry.id} className="relative">
                            {bulkActionMode && (
                              <div className="absolute top-2 left-2 z-10">
                                <Button
                                  variant={selectedJobs.includes(entry.id) ? "default" : "outline"}
                                  size="sm"
                                  className="h-6 w-6 p-0"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleJobSelection(entry.id);
                                  }}
                                >
                                  {selectedJobs.includes(entry.id) ? (
                                    <CheckSquare className="h-4 w-4" />
                                  ) : (
                                    <Square className="h-4 w-4" />
                                  )}
                                </Button>
                              </div>
                            )}
                            <KanbanCard
                              key={entry.id}
                              id={entry.id}
                              entry={entry}
                              onView={(entryId) => {
                                if (bulkActionMode) {
                                  toggleJobSelection(entryId);
                                } else {
                                  const originalEntry = (pipelineData[stage.key] || []).find(e => e.id === entryId);
                                  if (originalEntry) {
                                    navigate(`/contact/${originalEntry.contact_id}`);
                                  }
                                }
                              }}
                              onDelete={handleDeleteEntry}
                              canDelete={isManager}
                              isDragging={activeId === entry.id}
                              onAssignmentChange={fetchPipelineData}
                            />
                          </div>
                        ))}
                      </KanbanColumn>
                  </div>
                );
              })}
            </div>
            <ScrollBar orientation="horizontal" />
          </ScrollArea>
          
          <DragOverlay>
            {activeId ? (
              <div className="transform rotate-3 opacity-90">
                {(() => {
                  // Find the active entry
                  for (const [status, entries] of Object.entries(pipelineData)) {
                    const entryArray = Array.isArray(entries) ? entries : [];
                    const entry = entryArray.find((e: any) => e.id === activeId);
                    if (entry) {
                      const transformedEntry = transformToKanbanEntry(entry);
                      return (
                        <KanbanCard
                          id={transformedEntry.id}
                          entry={transformedEntry}
                          onView={() => {}}
                          onDelete={() => {}}
                          canDelete={false}
                          isDragging={true}
                        />
                      );
                    }
                  }
                  return null;
                })()}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* Remove Lead Form since this is now for Jobs */}

      {/* Transition Reason Dialog */}
      <TransitionReasonDialog
        open={reasonDialogOpen}
        onOpenChange={setReasonDialogOpen}
        onConfirm={handleReasonConfirm}
        fromStatus={pendingTransition?.fromStatus || ''}
        toStatus={pendingTransition?.toStatus || ''}
        isBackward={false}
      />
    </div>
  );
};

export default Pipeline;