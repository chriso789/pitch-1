import React, { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Constants } from "@/integrations/supabase/types";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/dashboard/StatCard";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ActionsSelector } from "@/components/ui/actions-selector";
import { useLocation } from "@/contexts/LocationContext";
import { useEffectiveTenantId } from "@/hooks/useEffectiveTenantId";
import { 
  Search, 
  Plus, 
  MapPin, 
  Calendar, 
  DollarSign, 
  User,
  Filter,
  Eye,
  Phone,
  Mail,
  MessageSquare,
  Trash2,
  Briefcase
} from "lucide-react";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { FloatingChatWidget } from "@/components/messaging/FloatingChatWidget";
import { FloatingEmailComposer } from "@/components/messaging/FloatingEmailComposer";
import { SimpleJobMap } from "@/components/maps/SimpleJobMap";

interface Job {
  id: string;
  job_number: string;
  name: string;
  description: string;
  status: string;
  created_at: string;
  updated_at: string;
  contact_id: string;
  project_id: string;
  tenant_id: string;
  created_by: string;
  contacts?: {
    first_name: string;
    last_name: string;
    email: string;
    phone: string;
    address_street: string;
    address_city: string;
    address_state: string;
    location_id: string;
  };
  projects?: {
    name: string;
    estimated_completion_date: string;
    status: string;
  };
}

export const Jobs = () => {
  const tenantId = useEffectiveTenantId();
  const { currentLocationId } = useLocation();
  if (!tenantId) return null;
  return <ScopedJobs key={JSON.stringify([tenantId, currentLocationId])} tenantId={tenantId} currentLocationId={currentLocationId} />;
};

function ScopedJobs({ tenantId, currentLocationId }: { tenantId: string; currentLocationId: string | null }) {
  const navigate = useNavigate();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [filteredJobs, setFilteredJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [activeChatContact, setActiveChatContact] = useState<any>(null);
  const [activeEmailContact, setActiveEmailContact] = useState<any>(null);
  const [mapCenter, setMapCenter] = useState<any>(null);

  useEffect(() => {
    fetchJobs();
  }, [currentLocationId]);

  useEffect(() => {
    filterJobs();
  }, [jobs, searchTerm, statusFilter]);

  const fetchJobs = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      // Get user profile for role-based filtering
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', user.id)
        .maybeSingle();

      let query = supabase
        .from("jobs")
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
            location_id
          ),
          projects (
            name,
            estimated_completion_date,
            status
          )
        `)
        .eq("tenant_id", tenantId)
        .or("is_deleted.is.null,is_deleted.eq.false")
        .order("created_at", { ascending: false });

      // Apply role-based filtering for users and managers
      if (profile?.role === 'project_manager' || profile?.role === 'sales_manager' || profile?.role === 'regional_manager') {
        // Get user's location assignments
        const { data: locationAssignments } = await supabase
          .from('user_location_assignments')
          .select('location_id')
          .eq('user_id', user.id)
          .eq('is_active', true);

        const assignedLocationIds = locationAssignments?.map(assignment => assignment.location_id) || [];

        if (assignedLocationIds.length > 0) {
          // Filter jobs by contact location
          const { data: contactsInLocations } = await supabase
            .from('contacts')
            .select('id')
            .eq('tenant_id', tenantId)
            .or(`location_id.in.(${assignedLocationIds.join(',')}),location_id.is.null`);

          const contactIds = contactsInLocations?.map(contact => contact.id) || [];
          
          if (contactIds.length > 0) {
            query = query.in('contact_id', contactIds);
          } else {
            // No contacts in assigned locations, return empty
            setJobs([]);
            setFilteredJobs([]);
            setLoading(false);
            return;
          }
        } else {
          // No locations assigned, show jobs for contacts without location
          const { data: contactsWithoutLocation } = await supabase
            .from('contacts')
            .select('id')
            .eq('tenant_id', tenantId)
            .is('location_id', null);

          const contactIds = contactsWithoutLocation?.map(contact => contact.id) || [];
          
          if (contactIds.length > 0) {
            query = query.in('contact_id', contactIds);
          } else {
            setJobs([]);
            setFilteredJobs([]);
            setLoading(false);
            return;
          }
        }
      }
      // Admins and masters see all jobs (no additional filtering)

      // Apply current location filter if selected
      if (currentLocationId) {
        // Get contacts in the selected location
        const { data: contactsInLocation } = await supabase
          .from('contacts')
          .select('id')
          .eq('tenant_id', tenantId)
          .eq('location_id', currentLocationId);

        const contactIds = contactsInLocation?.map(c => c.id) || [];
        if (contactIds.length > 0) {
          query = query.in('contact_id', contactIds);
        } else {
          setJobs([]);
          setFilteredJobs([]);
          setLoading(false);
          return;
        }
      }

      const { data, error } = await query;

      if (error) throw error;
      setJobs((data as any) || []);
    } catch (error) {
      console.error("Error fetching jobs:", error);
      toast.error("Failed to load jobs");
    } finally {
      setLoading(false);
    }
  };

  const filterJobs = () => {
    let filtered = jobs;

    // Search filter
    if (searchTerm) {
      filtered = filtered.filter(job =>
        job.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (job.job_number || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        `${job.contacts?.first_name} ${job.contacts?.last_name}`.toLowerCase().includes(searchTerm.toLowerCase()) ||
        job.contacts?.address_street?.toLowerCase().includes(searchTerm.toLowerCase())
      );
    }

    // Status filter
    if (statusFilter !== "all") {
      filtered = filtered.filter(job => job.status === statusFilter);
    }

    setFilteredJobs(filtered);
  };

  const getStatusColor = (status: string) => {
    switch (status.toLowerCase()) {
      case 'ready_for_approval':
      case 'pending':
        return 'bg-yellow-100 text-yellow-800 border-yellow-300';
      case 'production':
      case 'in_progress':
        return 'bg-blue-100 text-blue-800 border-blue-300';
      case 'closed':
      case 'completed':
        return 'bg-green-100 text-green-800 border-green-300';
      case 'cancelled':
        return 'bg-red-100 text-red-800 border-red-300';
      default:
        return 'bg-gray-100 text-gray-800 border-gray-300';
    }
  };

  const formatStatus = (status: string) => {
    return status.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  };

  const handleCall = (job: Job) => {
    if (job.contacts?.phone) {
      const contactData = {
        id: job.contact_id,
        name: `${job.contacts.first_name} ${job.contacts.last_name}`,
        phone: job.contacts.phone,
        email: job.contacts.email,
        address: job.contacts.address_street ? `${job.contacts.address_street}, ${job.contacts.address_city}, ${job.contacts.address_state}` : '',
        leadScore: 0,
        status: job.status,
        type: 'job'
      };
      
      navigate(`/?section=dialer&contact=${contactData.id}`, { 
        state: { preloadedContact: contactData } 
      });
    } else {
      toast.error('No phone number available');
    }
  };

  const handleDeleteJob = async (jobId: string, jobName: string) => {
    if (!confirm(`Are you sure you want to delete job "${jobName}"? This action cannot be undone.`)) {
      return;
    }

    try {
      const { error } = await supabase
        .from('jobs')
        .delete()
        .eq('id', jobId)
        .eq('tenant_id', tenantId);

      if (error) throw error;

      toast.success(`Job "${jobName}" deleted successfully`);
      fetchJobs();
    } catch (error) {
      console.error('Error deleting job:', error);
      toast.error('Failed to delete job');
    }
  };

  const JobActionsDropdown = ({ job }: { job: Job }) => {
    const actions = [
      {
        label: "View Details Page",
        icon: Eye,
        onClick: () => navigate(`/job/${job.id}`)
      },
      ...(job.contacts?.phone ? [{
        label: "Call Contact", 
        icon: Phone,
        onClick: () => handleCall(job)
      }] : []),
      ...(job.contacts?.phone ? [{
        label: "Text Contact",
        icon: MessageSquare,
        onClick: () => setActiveChatContact({ 
          id: job.contact_id, 
          name: `${job.contacts.first_name} ${job.contacts.last_name}`, 
          phone: job.contacts.phone 
        })
      }] : []),
      ...(job.contacts?.email ? [{
        label: "Email Contact",
        icon: Mail,
        onClick: () => setActiveEmailContact({ 
          id: job.contact_id, 
          name: `${job.contacts.first_name} ${job.contacts.last_name}`, 
          email: job.contacts.email 
        })
      }] : []),
      {
        label: "Map Surrounding Jobs",
        icon: MapPin,
        onClick: () => setMapCenter({
          lat: 27.0820246, // Default lat
          lng: -82.19621560000002, // Default lng
          address: job.contacts?.address_street ? `${job.contacts.address_street}, ${job.contacts.address_city}, ${job.contacts.address_state}` : ''
        }),
        separator: true
      },
      {
        label: "Delete",
        icon: Trash2,
        onClick: () => handleDeleteJob(job.id, job.name),
        variant: 'destructive' as const,
        separator: true
      }
    ];

    return <ActionsSelector actions={actions} />;
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Loading jobs...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Jobs</h1>
          <p className="text-muted-foreground">
            Manage and track all your roofing jobs
          </p>
        </div>
        <Button onClick={() => {
          toast.info("Jobs are created from contacts. Go to a contact profile and create a lead, then convert it to a job.");
          navigate('/client-list');
        }}>
          <Plus className="h-4 w-4 mr-2" />
          New Job
        </Button>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground h-4 w-4" />
                <Input
                  placeholder="Search jobs, job numbers, or customers..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>
            <div className="flex gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 border border-input bg-background rounded-md text-sm"
              >
                <option value="all">All Statuses</option>
                {[...new Set([...Constants.public.Enums.job_status, ...jobs.map(job => job.status)])].map(status => (
                  <option key={status} value={status}>{formatStatus(status)}</option>
                ))}
              </select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard
          label="Total Jobs"
          value={jobs.length}
          icon={Briefcase}
          iconBgClass="bg-primary/10"
          iconClass="text-primary"
        />
        <StatCard
          label="Awaiting Approval"
          value={jobs.filter(job => job.status === 'ready_for_approval' || job.status === 'pending').length}
          icon={Calendar}
          iconBgClass="bg-warning/10"
          iconClass="text-warning"
        />
        <StatCard
          label="In Progress"
          value={jobs.filter(job => job.status === 'production' || job.status === 'in_progress').length}
          icon={MapPin}
          iconBgClass="bg-secondary/10"
          iconClass="text-secondary"
        />
        <StatCard
          label="Closed"
          value={jobs.filter(job => job.status === 'closed' || job.status === 'completed').length}
          icon={DollarSign}
          iconBgClass="bg-success/10"
          iconClass="text-success"
          valueClass="text-success"
        />
      </div>

      {/* Jobs List */}
      <div className="grid gap-4">
        {filteredJobs.length === 0 ? (
          <Card>
            <CardContent className="p-8 text-center">
              <div className="text-muted-foreground mb-4">
                <User className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <h3 className="text-lg font-semibold mb-2">No jobs found</h3>
                <p>
                  {searchTerm || statusFilter !== 'all'
                    ? "Try adjusting your search or filters"
                    : "Create your first job to get started"}
                </p>
              </div>
              {!searchTerm && statusFilter === 'all' && (
                <Button onClick={() => {
                  toast.info("Jobs are created from contacts. Create a contact first, then create a lead and convert it to a job.");
                  navigate('/client-list');
                }}>
                  <Plus className="h-4 w-4 mr-2" />
                  Create First Job
                </Button>
              )}
            </CardContent>
          </Card>
        ) : (
          filteredJobs.map((job) => (
            <Card key={job.id} className="hover:shadow-md transition-shadow">
              <CardContent className="p-6">
                <div className="flex items-start justify-between">
                <div className="flex-1 space-y-3">
                    <div className="flex items-start gap-3">
                      <div className="flex-1">
                        <h3 className="text-xl font-bold text-foreground">
                          {job.job_number || 'No Job Number'}
                        </h3>
                        <p className="text-sm text-muted-foreground mt-1">
                          {job.contacts?.first_name} {job.contacts?.last_name}
                        </p>
                      </div>
                      <Badge className={`text-xs ${getStatusColor(job.status)}`}>
                        {formatStatus(job.status)}
                      </Badge>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-muted-foreground">
                      <div className="flex items-center gap-2">
                        <User className="h-4 w-4" />
                        <span>
                          {job.contacts?.first_name} {job.contacts?.last_name}
                        </span>
                      </div>
                      
                      {job.contacts?.address_street && (
                        <div className="flex items-center gap-2">
                          <MapPin className="h-4 w-4" />
                          <span>
                            {job.contacts.address_street}, {job.contacts.address_city}, {job.contacts.address_state}
                          </span>
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <Calendar className="h-4 w-4" />
                        <span>
                          Created: {new Date(job.created_at).toLocaleDateString()}
                        </span>
                      </div>

                      {job.projects?.estimated_completion_date && (
                        <div className="flex items-center gap-2">
                          <Calendar className="h-4 w-4" />
                          <span>
                            Due: {new Date(job.projects.estimated_completion_date).toLocaleDateString()}
                          </span>
                        </div>
                      )}
                    </div>

                    {job.description && (
                      <p className="text-sm text-muted-foreground line-clamp-2">
                        {job.description}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 ml-4">
                    <JobActionsDropdown job={job} />
                  </div>
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      {/* Floating Components */}
      {activeChatContact && (
        <FloatingChatWidget
          isOpen={!!activeChatContact}
          onClose={() => setActiveChatContact(null)}
          contactName={activeChatContact.name}
          contactPhone={activeChatContact.phone}
          messages={[]}
          onSendMessage={() => {}}
        />
      )}

      {activeEmailContact && (
        <FloatingEmailComposer
          isOpen={!!activeEmailContact}
          onClose={() => setActiveEmailContact(null)}
          recipients={[]}
          defaultRecipient={activeEmailContact}
          onSendEmail={() => {}}
        />
      )}

      {mapCenter && (
        <SimpleJobMap
          isOpen={!!mapCenter}
          onClose={() => setMapCenter(null)}
          centerLocation={mapCenter}
          radiusMiles={5}
          locations={[]}
        />
      )}
    </div>
  );
}
