import React, { useState, useMemo } from "react";
import { usePipelineStages } from "@/hooks/usePipelineStages";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EnhancedLeadCreationDialog } from "@/components/EnhancedLeadCreationDialog";
import { MetricCard } from "@/components/dashboard/MetricCard";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useNavigate } from "react-router-dom";
import { useEffectiveTenantId } from "@/hooks/useEffectiveTenantId";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useCompanySwitcher } from "@/hooks/useCompanySwitcher";
import { useLocation } from "@/contexts/LocationContext";
import { DashboardAIAssistant } from "./DashboardAIAssistant";
import DashboardCalendar from "./DashboardCalendar";
import { cn } from "@/lib/utils";
import { 
  DollarSign, 
  TrendingUp, 
  Users, 
  Calendar,
  HomeIcon,
  Wrench,
  CheckCircle,
  Clock,
  AlertTriangle,
  Plus,
  UserCircle,
  FileCheck,
  Eye,
  Download,
  Printer,
  ChevronDown,
  HardHat,
  Home,
  Activity,
  Building2,
  MapPin,
  Wallet
} from "lucide-react";
import { DateRange } from "react-day-picker";
import { subDays, format } from "date-fns";
import { exportToCSV } from "@/lib/export-utils";
import { toast } from "sonner";

const Dashboard = () => {
  const navigate = useNavigate();
  const { user } = useCurrentUser();
  const { activeCompany } = useCompanySwitcher();
  const { currentLocationId, currentLocation } = useLocation();
  const effectiveTenantId = useEffectiveTenantId();
  const [dateRange, setDateRange] = useState<DateRange | undefined>({
    from: subDays(new Date(), 90),
    to: new Date()
  });

  // Fetch Job Action Items metrics - filtered by location
  const { data: unassignedLeads = 0 } = useQuery({
    queryKey: ['dashboard-unassigned-leads', effectiveTenantId, dateRange, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      let query = supabase
        .from('pipeline_entries')
        .select('*', { count: 'exact', head: true })
        .eq('tenant_id', effectiveTenantId!)
        .is('assigned_to', null)
        .in('status', ['lead', 'estimate', 'negotiating']);
      
      // Filter by location if selected
      if (currentLocationId) {
        query = query.eq('location_id', currentLocationId);
      }
      
      if (dateRange?.from) {
        query = query.gte('created_at', dateRange.from.toISOString());
      }
      if (dateRange?.to) {
        query = query.lte('created_at', dateRange.to.toISOString());
      }
      
      const { count, error } = await query;
      if (error) throw error;
      return count || 0;
    }
  });

  const { data: jobsForApproval = 0 } = useQuery({
    queryKey: ['dashboard-jobs-approval', effectiveTenantId, dateRange, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      let query = supabase
        .from('pipeline_entries')
        .select('*', { count: 'exact', head: true })
        .eq('tenant_id', effectiveTenantId!)
        .eq('status', 'ready_for_approval');
      
      // Filter by location if selected
      if (currentLocationId) {
        query = query.eq('location_id', currentLocationId);
      }
      
      if (dateRange?.from) {
        query = query.gte('created_at', dateRange.from.toISOString());
      }
      if (dateRange?.to) {
        query = query.lte('created_at', dateRange.to.toISOString());
      }
      
      const { count, error } = await query;
      if (error) throw error;
      return count || 0;
    }
  });

  const { data: jobsInProgress = 0 } = useQuery({
    queryKey: ['dashboard-jobs-progress', effectiveTenantId, dateRange, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      let query = supabase
        .from('pipeline_entries')
        .select('*', { count: 'exact', head: true })
        .eq('tenant_id', effectiveTenantId!)
        .in('status', ['project', 'production', 'installation']);
      
      // Filter by location if selected
      if (currentLocationId) {
        query = query.eq('location_id', currentLocationId);
      }
      
      if (dateRange?.from) {
        query = query.gte('created_at', dateRange.from.toISOString());
      }
      if (dateRange?.to) {
        query = query.lte('created_at', dateRange.to.toISOString());
      }
      
      const { count, error } = await query;
      if (error) throw error;
      return count || 0;
    }
  });

  const { data: watchListCount = 0 } = useQuery({
    queryKey: ['dashboard-watch-list', effectiveTenantId, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      let query = supabase
        .from('pipeline_entries')
        .select('metadata, location_id')
        .eq('tenant_id', effectiveTenantId!)
        .not('metadata', 'is', null);
      
      // Filter by location if selected
      if (currentLocationId) {
        query = query.eq('location_id', currentLocationId);
      }
      
      const { data, error } = await query;
      if (error) throw error;
      const watchList = data?.filter(entry => {
        const metadata = entry.metadata as any;
        return metadata?.watch_list === true;
      }) || [];
      return watchList.length;
    }
  });

  const { data: leadsCount = 0 } = useQuery({
    queryKey: ['dashboard-leads-count', effectiveTenantId, dateRange, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      let query = supabase
        .from('pipeline_entries')
        .select('*', { count: 'exact', head: true })
        .eq('tenant_id', effectiveTenantId!)
        .eq('status', 'lead');
      
      // Filter by location if selected
      if (currentLocationId) {
        query = query.eq('location_id', currentLocationId);
      }
      
      if (dateRange?.from) {
        query = query.gte('created_at', dateRange.from.toISOString());
      }
      if (dateRange?.to) {
        query = query.lte('created_at', dateRange.to.toISOString());
      }
      
      const { count, error } = await query;
      if (error) throw error;
      return count || 0;
    }
  });

  // Pipeline status counts - server-side aggregation via RPC (no 1000-row limit)
  const { data: pipelineStatusCounts = {}, isError: pipelineError } = useQuery({
    queryKey: ['dashboard-pipeline-counts', user?.id, effectiveTenantId, currentLocationId],
    queryFn: async () => {
      if (!user) return {};
      
      const tenantId = effectiveTenantId;
      if (!tenantId) {
        console.warn('[Dashboard] No tenant_id available for pipeline query');
        return {};
      }
      
      console.log('[Dashboard] Fetching pipeline counts via RPC for tenant:', tenantId, 'location:', currentLocationId);
      
      const { data, error } = await supabase.rpc('get_pipeline_status_counts', {
        p_tenant_id: tenantId,
        p_location_id: currentLocationId || null,
        p_user_id: user.id,
        p_user_role: user.role || ''
      });
      
      if (error) {
        console.error('[Dashboard] Pipeline RPC error:', error);
        throw error;
      }
      
      const counts: Record<string, number> = {};
      (data || []).forEach((row: { status: string; count: number }) => {
        counts[row.status] = row.count;
      });
      
      console.log('[Dashboard] Pipeline counts:', counts);
      return counts;
    },
    enabled: !!user && !!effectiveTenantId,
    retry: 2
  });

  // Revenue — sum of estimated_value on won pipeline entries (completed/closed)
  // Falls back to project_invoices total if pipeline_entries values are empty.
  const { data: revenueData } = useQuery({
    queryKey: ['dashboard-revenue', effectiveTenantId, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      let q = supabase
        .from('pipeline_entries')
        .select('estimated_value, status, updated_at, location_id')
        .eq('tenant_id', effectiveTenantId!)
        .in('status', ['completed', 'closed']);
      if (currentLocationId) q = q.eq('location_id', currentLocationId);
      const { data } = await q;

      const total = (data || []).reduce(
        (s, r: any) => s + (Number(r.estimated_value) || 0),
        0
      );

      // % change vs prior month (based on updated_at)
      const now = new Date();
      const startThis = new Date(now.getFullYear(), now.getMonth(), 1);
      const startPrev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const sumIn = (from: Date, to: Date) =>
        (data || [])
          .filter((r: any) => {
            const d = new Date(r.updated_at);
            return d >= from && d < to;
          })
          .reduce((s, r: any) => s + (Number(r.estimated_value) || 0), 0);
      const thisMonth = sumIn(startThis, now);
      const prevMonth = sumIn(startPrev, startThis);
      const change = prevMonth > 0 ? ((thisMonth - prevMonth) / prevMonth) * 100 : 0;

      return { total, change };
    }
  });

  const { data: activeProjects = 0 } = useQuery({
    queryKey: ['dashboard-active-projects', effectiveTenantId, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      let q = supabase
        .from('projects')
        .select('*', { count: 'exact', head: true })
        .eq('tenant_id', effectiveTenantId!)
        .eq('status', 'active');
      if (currentLocationId) q = q.eq('location_id', currentLocationId);
      const { count } = await q;
      return count || 0;
    }
  });

  // Completed this month — pipeline_entries marked completed in current month
  // (projects.actual_completion_date is rarely populated in practice).
  const { data: completedThisMonth = 0 } = useQuery({
    queryKey: ['dashboard-completed-month', effectiveTenantId, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      const start = new Date();
      start.setDate(1);
      start.setHours(0, 0, 0, 0);

      let q = supabase
        .from('pipeline_entries')
        .select('*', { count: 'exact', head: true })
        .eq('tenant_id', effectiveTenantId!)
        .eq('status', 'completed')
        .gte('updated_at', start.toISOString());
      if (currentLocationId) q = q.eq('location_id', currentLocationId);
      const { count } = await q;
      return count || 0;
    }
  });

  // Profit margin — actual margin from completed entries' estimates when present,
  // otherwise falls back to the tenant's average target margin from calc templates.
  const { data: profitMargin } = useQuery({
    queryKey: ['dashboard-profit-margin', effectiveTenantId, currentLocationId],
    enabled: !!effectiveTenantId,
    queryFn: async () => {
      let q = supabase
        .from('pipeline_entries')
        .select('id, estimates(actual_margin_percent, selling_price), location_id')
        .eq('tenant_id', effectiveTenantId!)
        .in('status', ['completed', 'closed']);
      if (currentLocationId) q = q.eq('location_id', currentLocationId);
      const { data } = await q;

      const margins: number[] = [];
      (data || []).forEach((r: any) => {
        const est = Array.isArray(r.estimates) ? r.estimates[0] : r.estimates;
        const m = Number(est?.actual_margin_percent);
        if (Number.isFinite(m) && m > 0) margins.push(m);
      });

      if (margins.length > 0) {
        const value = margins.reduce((a, b) => a + b, 0) / margins.length;
        return { value, change: 0, source: 'actual' as const };
      }

      // Fallback: average target margin from tenant's active calc templates
      const { data: tpl } = await supabase
        .from('estimate_calculation_templates')
        .select('target_profit_percentage')
        .eq('tenant_id', effectiveTenantId!)
        .eq('is_active', true);
      const targets = (tpl || [])
        .map((t: any) => Number(t.target_profit_percentage))
        .filter((n) => Number.isFinite(n) && n > 0);
      const value = targets.length > 0
        ? targets.reduce((a, b) => a + b, 0) / targets.length
        : 0;
      return { value, change: 0, source: 'target' as const };
    }
  });



  // Export handlers
  const handleExportCSV = () => {
    const csvData = [
      // Pipeline Summary (dynamic stages)
      ...dashboardPipelineData.map(s => ({ section: 'Pipeline Summary', status: s.status, count: s.count })),
      {},
      // Progress Metrics
      { section: 'Progress', metric: 'Unassigned Leads', value: unassignedLeads },
      { section: 'Progress', metric: 'Jobs for Approval', value: jobsForApproval },
      { section: 'Progress', metric: 'Jobs in Progress', value: jobsInProgress },
      { section: 'Progress', metric: 'Watch List', value: watchListCount },
    ];

    const timestamp = format(new Date(), 'yyyyMMdd_HHmm');
    const metadata = [
      `Dashboard Export - Generated: ${format(new Date(), 'PPpp')}`,
      `Date Range: ${dateRange?.from ? format(dateRange.from, 'PP') + (dateRange.to ? ' - ' + format(dateRange.to, 'PP') : ' onward') : 'All dates'}`,
      ''
    ];

    exportToCSV(csvData, `dashboard_export_${timestamp}.csv`, metadata);
    toast.success('Dashboard data exported to CSV');
  };

  const handlePrint = () => {
    window.print();
    toast.success('Opening print dialog');
  };

  const formatPctChange = (n?: number) => {
    if (!n || !Number.isFinite(n)) return '0%';
    const sign = n > 0 ? '+' : '';
    return `${sign}${n.toFixed(1)}%`;
  };

  const metrics = [
    {
      title: "Total Revenue",
      value: revenueData?.total ? `$${revenueData.total.toLocaleString()}` : "$0",
      change: formatPctChange(revenueData?.change),
      icon: DollarSign,
      color: "text-success"
    },
    {
      title: "Active Projects",
      value: String(activeProjects),
      change: "+0",
      icon: Wrench,
      color: "text-primary"
    },
    {
      title: "Completed This Month",
      value: String(completedThisMonth),
      change: "+0",
      icon: CheckCircle,
      color: "text-success"
    },
    {
      title: "Avg Profit Margin",
      value: profitMargin?.value ? `${profitMargin.value.toFixed(1)}%` : "0%",
      change: profitMargin?.source === 'target' ? 'target' : formatPctChange(profitMargin?.change),
      icon: TrendingUp,
      color: "text-success"
    }
  ];

  // Dynamic pipeline stages from database (synced with Kanban board)
  const { stages } = usePipelineStages();

  const dashboardPipelineData = useMemo(() => 
    stages
      .filter(stage => {
        // Hide MSFH (My Safe Florida Home) stages from the dashboard pipeline overview
        const name = (stage.name || '').toLowerCase();
        const key = (stage.key || '').toLowerCase();
        return !name.includes('msfh') && !key.includes('msfh')
          // Hide closed/lost terminal stages from dashboard; still tracked on pipeline page
          && !name.includes('closed') && !key.includes('closed')
          && !name.includes('lost') && !key.includes('lost');
      })
      .map(stage => ({
        status: stage.name,
        count: (pipelineStatusCounts as Record<string, number>)[stage.key] || 0,
        color: stage.color, // Tailwind class like bg-blue-500
        key: stage.key,
      })),
    [stages, pipelineStatusCounts]
  );

  const getStatusColor = (status: string) => {
    const stage = stages.find(s => s.name === status);
    return stage ? `${stage.color} text-white` : "bg-muted";
  };

  return (
    <div className="space-y-4 md:space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 md:gap-4">
        <div className="flex items-center justify-between w-full">
          <div>
          <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl md:text-3xl font-bold gradient-primary bg-clip-text text-transparent">
                {activeCompany?.tenant_name || 'PITCH'} Dashboard
              </h1>
              {currentLocation && (
                <Badge variant="outline" className="text-xs md:text-sm">
                  <MapPin className="h-3 w-3 mr-1" />
                  {currentLocation.name}
                </Badge>
              )}
            </div>
            <p className="text-sm md:text-base text-muted-foreground">
              Welcome back! Here's your roofing business overview.
            </p>
          </div>
          {activeCompany?.logo_url && (
            <img 
              src={activeCompany.logo_url} 
              alt={activeCompany.tenant_name}
              className="h-12 w-auto object-contain rounded-md"
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateRangePicker
            value={dateRange}
            onChange={setDateRange}
            data-testid="dashboard-date-filter"
            allowAllDates
          />
          
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-9">
                <Download className="h-4 w-4 mr-1 md:mr-2" />
                <span className="hidden sm:inline">Export</span>
                <ChevronDown className="h-4 w-4 ml-1" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="z-[70]">
              <DropdownMenuItem onClick={handleExportCSV} data-testid="dashboard-export-data">
                <Download className="h-4 w-4 mr-2" />
                Export CSV
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button variant="outline" size="sm" onClick={handlePrint} data-testid="dashboard-print" className="h-9">
            <Printer className="h-4 w-4" />
          </Button>

          <div className="hidden sm:flex items-center gap-2 text-muted-foreground">
            <Clock className="h-4 w-4" />
            <span className="text-sm">
              {new Date().toLocaleTimeString()}
            </span>
          </div>
        </div>
      </div>

      {/* Floating AI Assistant */}
      <DashboardAIAssistant />

      {/* Quick Actions */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-6">
        <EnhancedLeadCreationDialog
          trigger={
            <Card className="shadow-soft border-0 hover:shadow-medium transition-smooth cursor-pointer gradient-primary touch-manipulation active:scale-[0.98]">
              <CardContent className="p-3 md:p-6 text-center text-white">
                <Plus className="h-5 w-5 md:h-8 md:w-8 mx-auto mb-1 md:mb-2" />
                <h3 className="font-semibold text-xs md:text-base mb-0.5 md:mb-1">New Lead</h3>
                <p className="text-[10px] md:text-sm opacity-90 hidden sm:block">Add a new lead to the pipeline</p>
              </CardContent>
            </Card>
          }
          onLeadCreated={() => {
            console.log('New lead created');
          }}
        />
        
        <Card 
          className="shadow-soft border-0 hover:shadow-medium transition-smooth cursor-pointer gradient-secondary touch-manipulation active:scale-[0.98]"
          onClick={() => navigate('/estimates')}
        >
          <CardContent className="p-3 md:p-6 text-center text-white">
            <DollarSign className="h-5 w-5 md:h-8 md:w-8 mx-auto mb-1 md:mb-2" />
            <h3 className="font-semibold text-xs md:text-base mb-0.5 md:mb-1">Create Estimate</h3>
            <p className="text-[10px] md:text-sm opacity-90 hidden sm:block">Build a new roof estimate</p>
          </CardContent>
        </Card>
        
        <Card
          className="shadow-soft border-0 hover:shadow-medium transition-smooth cursor-pointer gradient-success touch-manipulation active:scale-[0.98]"
          onClick={() => navigate('/production')}
        >
          <CardContent className="p-3 md:p-6 text-center text-white">
            <Wrench className="h-5 w-5 md:h-8 md:w-8 mx-auto mb-1 md:mb-2" />
            <h3 className="font-semibold text-xs md:text-base mb-0.5 md:mb-1">Schedule Work</h3>
            <p className="text-[10px] md:text-sm opacity-90 hidden sm:block">Manage project schedules</p>
          </CardContent>
        </Card>

        <Card
          className="shadow-soft border-0 hover:shadow-medium transition-smooth cursor-pointer bg-gradient-to-br from-amber-500 to-yellow-600 touch-manipulation active:scale-[0.98]"
          onClick={() => navigate('/my-money')}
        >
          <CardContent className="p-3 md:p-6 text-center text-white">
            <Wallet className="h-5 w-5 md:h-8 md:w-8 mx-auto mb-1 md:mb-2" />
            <h3 className="font-semibold text-xs md:text-base mb-0.5 md:mb-1">My Money</h3>
            <p className="text-[10px] md:text-sm opacity-90 hidden sm:block">Commissions, draws & earnings</p>
          </CardContent>
        </Card>
      </div>


      {/* Pipeline Overview */}
      <Card className="shadow-soft border-0">
        <CardHeader className="pb-3 md:pb-6">
          <CardTitle className="flex items-center gap-2 text-base md:text-lg">
            <TrendingUp className="h-4 w-4 md:h-5 md:w-5 text-primary" />
            Pipeline Status
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="flex flex-wrap gap-2 md:gap-3">
            {dashboardPipelineData.map((stage, index) => (
              <div key={index} className="text-center min-w-[80px] flex-1">
                <div className={`${stage.color} rounded-lg p-2 md:p-3 mb-1`}>
                  <div className="text-lg md:text-2xl font-bold text-white">{stage.count}</div>
                </div>
                <div className="text-xs font-medium text-foreground truncate">{stage.status}</div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Progress Section */}
      <div className="space-y-3">
        <h2 className="text-xl md:text-2xl font-bold">Progress</h2>
        <div className="space-y-3">
          <h3 className="text-xs md:text-sm font-semibold text-muted-foreground tracking-wide">PROGRESS</h3>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
            <MetricCard
              title="Unassigned Leads"
              count={unassignedLeads}
              icon={UserCircle}
              onClick={() => navigate('/client-list?rep=unassigned')}
            />
            <MetricCard
              title="Jobs for Approval"
              count={jobsForApproval}
              icon={FileCheck}
              variant="warning"
              onClick={() => navigate('/pipeline')}
            />
            <MetricCard
              title="Jobs in Progress"
              count={jobsInProgress}
              icon={Wrench}
              onClick={() => navigate('/pipeline')}
            />
            <MetricCard
              title="Watch List"
              count={watchListCount}
              icon={Eye}
              onClick={() => navigate('/pipeline')}
            />
          </div>
        </div>
      </div>

      {/* Key Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-6">
        {metrics.map((metric, index) => (
          <Card key={index} className="shadow-soft border-0 hover:shadow-medium transition-smooth">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 md:pb-2 p-3 md:p-6">
              <CardTitle className="text-xs md:text-sm font-medium text-muted-foreground truncate pr-2">
                {metric.title}
              </CardTitle>
              <metric.icon className={`h-3 w-3 md:h-4 md:w-4 flex-shrink-0 ${metric.color}`} />
            </CardHeader>
            <CardContent className="pt-0 p-3 md:p-6">
              <div className="text-lg md:text-2xl font-bold truncate">{metric.value}</div>
              <p className="text-xs text-success flex items-center gap-1">
                <TrendingUp className="h-3 w-3 flex-shrink-0" />
                <span className="truncate">{metric.change} from last month</span>
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Calendar */}
      <DashboardCalendar />

    </div>
  );
};

export default Dashboard;