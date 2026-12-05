import { formatVivaTime, formatVivaDate } from '../../../utils/vivaTime';
import VivaPublicationStatus from '../../../components/common/VivaPublicationStatus';
import React, { useEffect, useState, useMemo } from "react";
import {
  CalendarDays, Search, Users, Clock, MapPin, Video,
  BarChart3, Download, RefreshCw, CheckCircle2, Shield,
  AlertTriangle, AlertCircle, ExternalLink, Layers
} from "lucide-react";

export default function PMVivaDashboard() {
  const [schedules, setSchedules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [batchFilter, setBatchFilter] = useState("ALL");
  const [modeFilter, setModeFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");

  const pmHeaders = {
    "Content-Type": "application/json",
    "x-user-role": "pm"
  };

  const fetchFinalizedSchedules = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/viva/pm-overview", { headers: pmHeaders });
      if (!res.ok) throw new Error("Failed to fetch PM overview");
      const periods = await res.json();
      
      let allSchedules = [];
      periods.forEach(p => {
        if (p.viva_schedules) {
          allSchedules = [...allSchedules, ...p.viva_schedules];
        }
      });
      setSchedules(allSchedules);
    } catch (err) {
      console.error("PM fetch error:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchFinalizedSchedules();
  }, []);

  // Compute analytics
  const analytics = useMemo(() => {
    const total = schedules.length;
    const batchMap = {};
    const supervisorMap = {};
    const assessorMap = {};
    const venueMap = {};
    let onlineCount = 0;
    let physicalCount = 0;
    let hybridCount = 0;
    let conflictsCount = 0;
    let outstandingCount = 0;
    let finalizedCount = 0;
    let publishedCount = 0;

    schedules.forEach(sch => {
      const b = sch.batchCode || sch.batch_code || sch.students?.batches?.batch_code || "Unknown";
      batchMap[b] = (batchMap[b] || 0) + 1;

      const sup = sch.supervisors?.name || "Unassigned";
      supervisorMap[sup] = (supervisorMap[sup] || 0) + 1;

      const ass = sch.assessors?.name || "Unassigned";
      assessorMap[ass] = (assessorMap[ass] || 0) + 1;

      const ven = sch.venue || "TBA";
      venueMap[ven] = (venueMap[ven] || 0) + 1;

      const m = (sch.attendance_mode || sch.mode || "PHYSICAL").toUpperCase();
      if (m === "ONLINE") onlineCount++;
      else if (m === "HYBRID") hybridCount++;
      else physicalCount++;

      if (sch.hasConflicts || (sch.conflicts && sch.conflicts.length > 0)) conflictsCount++;
      if (sch.hasOutstandingResponses) outstandingCount++;
      if (sch.status === "FINALIZED") finalizedCount++;
      if (sch.status === "PUBLISHED") publishedCount++;
    });

    return {
      total,
      batchMap,
      supervisorMap,
      assessorMap,
      venueMap,
      onlineCount,
      physicalCount,
      hybridCount,
      conflictsCount,
      outstandingCount,
      finalizedCount,
      publishedCount
    };
  }, [schedules]);

  // Filtered list
  const filtered = useMemo(() => {
    return schedules.filter(sch => {
      const q = searchQuery.toLowerCase();
      const matchesSearch = !q ||
        sch.students?.student_name?.toLowerCase().includes(q) ||
        sch.students?.cb_no?.toLowerCase().includes(q) ||
        sch.supervisors?.name?.toLowerCase().includes(q) ||
        sch.assessors?.name?.toLowerCase().includes(q) ||
        sch.venue?.toLowerCase().includes(q);

      const b = sch.batchCode || sch.batch_code || sch.students?.batches?.batch_code;
      const matchesBatch = batchFilter === "ALL" || b === batchFilter;
      const m = (sch.attendance_mode || sch.mode || "PHYSICAL").toUpperCase();
      const matchesMode = modeFilter === "ALL" || m === modeFilter;

      let matchesStatus = true;
      if (statusFilter === "CONFLICTS") {
        matchesStatus = Boolean(sch.hasConflicts || (sch.conflicts && sch.conflicts.length > 0));
      } else if (statusFilter === "OUTSTANDING") {
        matchesStatus = Boolean(sch.hasOutstandingResponses);
      } else if (statusFilter === "FINALIZED") {
        matchesStatus = sch.status === "FINALIZED" || sch.confirmationStatus === "FINALIZED";
      } else if (statusFilter === "PUBLISHED") {
        matchesStatus = sch.status === "PUBLISHED" || sch.confirmationStatus === "PUBLISHED";
      } else if (statusFilter === "READY") {
        matchesStatus = sch.confirmationStatus === "READY";
      } else if (statusFilter === "AWAITING_CONFIRMATIONS") {
        matchesStatus = sch.status === "AWAITING_CONFIRMATIONS" || sch.confirmationStatus === "PENDING" || sch.confirmationStatus === "SUPERVISOR_CONFIRMED" || sch.confirmationStatus === "ASSESSOR_CONFIRMED";
      }

      return matchesSearch && matchesBatch && matchesMode && matchesStatus;
    });
  }, [schedules, searchQuery, batchFilter, modeFilter, statusFilter]);

  const uniqueBatches = Object.keys(analytics.batchMap);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 p-6 md:p-8">
      {/* Header */}
      <div className="pb-6 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600">
            <Shield className="w-4 h-4" />
            <span>Project Management Office (PMO)</span>
          </div>
          <h1 className="text-2xl md:text-3xl font-bold text-slate-900 mt-1">Consolidated Viva Schedules Overview</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Cross-batch Viva monitoring, physical venue allocations, Teams meeting links, and conflict tracking.
          </p>
        </div>

        <button
          onClick={fetchFinalizedSchedules}
          className="flex items-center gap-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold px-4 py-2.5 rounded-xl shadow-sm transition-colors self-start"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Refresh Data</span>
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20 text-slate-400 gap-2">
          <RefreshCw className="w-5 h-5 animate-spin text-indigo-600" />
          <span>Aggregating cross-batch Viva records...</span>
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {/* Top High-level Metric Cards */}
          <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center font-bold">
                <Users className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-medium text-slate-500">Total Vivas</p>
                <p className="text-xl font-bold text-slate-900 mt-0.5">{analytics.total}</p>
              </div>
            </div>

            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold">
                <MapPin className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-medium text-slate-500">Physical</p>
                <p className="text-xl font-bold text-slate-900 mt-0.5">{analytics.physicalCount}</p>
              </div>
            </div>

            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                <Video className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-medium text-slate-500">Online (Teams)</p>
                <p className="text-xl font-bold text-slate-900 mt-0.5">{analytics.onlineCount}</p>
              </div>
            </div>

            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center font-bold">
                <BarChart3 className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-medium text-slate-500">Batches</p>
                <p className="text-xl font-bold text-slate-900 mt-0.5">{uniqueBatches.length}</p>
              </div>
            </div>

            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold ${analytics.conflictsCount > 0 ? "bg-rose-50 text-rose-600" : "bg-slate-50 text-slate-400"}`}>
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-medium text-slate-500">Conflicts</p>
                <p className={`text-xl font-bold mt-0.5 ${analytics.conflictsCount > 0 ? "text-rose-600" : "text-slate-900"}`}>{analytics.conflictsCount}</p>
              </div>
            </div>

            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold ${analytics.outstandingCount > 0 ? "bg-amber-50 text-amber-600" : "bg-emerald-50 text-emerald-600"}`}>
                <Clock className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-medium text-slate-500">Pending Resp.</p>
                <p className={`text-xl font-bold mt-0.5 ${analytics.outstandingCount > 0 ? "text-amber-600" : "text-slate-900"}`}>{analytics.outstandingCount}</p>
              </div>
            </div>
          </div>

          {/* Allocation Breakdown Panels */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Batch Breakdown */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900 mb-3 flex items-center justify-between">
                <span>Batch Distribution</span>
                <span className="text-xs font-normal text-slate-400">{uniqueBatches.length} Batches</span>
              </h3>
              <div className="space-y-2 text-xs">
                {Object.entries(analytics.batchMap).map(([batch, count]) => (
                  <div key={batch} className="flex items-center justify-between p-2 rounded-lg bg-slate-50">
                    <span className="font-semibold text-slate-800">{batch}</span>
                    <span className="font-bold text-indigo-600 font-mono">{count} students</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Supervisor Allocation */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900 mb-3 flex items-center justify-between">
                <span>Supervisor Allocation</span>
                <span className="text-xs font-normal text-slate-400">{Object.keys(analytics.supervisorMap).length} Supervisors</span>
              </h3>
              <div className="space-y-2 text-xs max-h-48 overflow-y-auto pr-1">
                {Object.entries(analytics.supervisorMap).map(([sup, count]) => (
                  <div key={sup} className="flex items-center justify-between p-2 rounded-lg bg-slate-50">
                    <span className="font-semibold text-slate-800 truncate max-w-[180px]">{sup}</span>
                    <span className="font-bold text-indigo-600 font-mono">{count} vivas</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Assessor Allocation */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900 mb-3 flex items-center justify-between">
                <span>Assessor Allocation</span>
                <span className="text-xs font-normal text-slate-400">{Object.keys(analytics.assessorMap).length} Assessors</span>
              </h3>
              <div className="space-y-2 text-xs max-h-48 overflow-y-auto pr-1">
                {Object.entries(analytics.assessorMap).map(([ass, count]) => (
                  <div key={ass} className="flex items-center justify-between p-2 rounded-lg bg-slate-50">
                    <span className="font-semibold text-slate-800 truncate max-w-[180px]">{ass}</span>
                    <span className="font-bold text-indigo-600 font-mono">{count} vivas</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Schedule Table (Read-Only) */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden p-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Consolidated Viva Schedule Across Batches</h3>
                <p className="text-xs text-slate-500">Showing {filtered.length} of {schedules.length} scheduled session(s)</p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="relative min-w-[200px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    placeholder="Search students, staff, venue..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-3 py-1.5 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                {uniqueBatches.length > 0 && (
                  <select
                    value={batchFilter}
                    onChange={(e) => setBatchFilter(e.target.value)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs bg-white text-slate-700"
                  >
                    <option value="ALL">All Batches</option>
                    {uniqueBatches.map(b => <option key={b} value={b}>{b}</option>)}
                  </select>
                )}

                <select
                  value={modeFilter}
                  onChange={(e) => setModeFilter(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs bg-white text-slate-700"
                >
                  <option value="ALL">All Modes</option>
                  <option value="PHYSICAL">Physical</option>
                  <option value="ONLINE">Online</option>
                  <option value="HYBRID">Hybrid</option>
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs bg-white text-slate-700"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="PUBLISHED">Published to Outlook</option>
                  <option value="FINALIZED">Finalized (Ready to Sync)</option>
                  <option value="READY">Fully Confirmed</option>
                  <option value="AWAITING_CONFIRMATIONS">Awaiting Confirmations</option>
                  <option value="CONFLICTS">With Conflicts ({analytics.conflictsCount})</option>
                  <option value="OUTSTANDING">Outstanding Responses ({analytics.outstandingCount})</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600 uppercase">
                    <th className="p-3">Batch</th>
                    <th className="p-3">Student</th>
                    <th className="p-3">Supervisor</th>
                    <th className="p-3">Assessor</th>
                    <th className="p-3">Date & Time</th>
                    <th className="p-3">Mode</th>
                    <th className="p-3">Physical Venue</th>
                    <th className="p-3">Teams Meeting</th>
                    <th className="p-3">Availability / Conflicts</th>
                    <th className="p-3">Publication Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                  {filtered.length === 0 ? (
                    <tr>
                      <td colSpan="10" className="p-8 text-center text-slate-400">
                        No Viva records match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    filtered.map(sch => {
                      const hasConf = sch.hasConflicts || (sch.conflicts && sch.conflicts.length > 0);
                      const teamsUrl = sch.teams_join_url || sch.publication?.teams_join_url;
                      const mode = (sch.attendance_mode || sch.mode || "PHYSICAL").toUpperCase();

                      return (
                        <tr key={sch.id} className={`hover:bg-slate-50/60 ${hasConf ? "bg-rose-50/30" : ""}`}>
                          <td className="p-3 font-bold text-indigo-700">
                            {sch.batchCode || sch.batch_code || sch.students?.batches?.batch_code || "FYP"}
                          </td>
                          <td className="p-3">
                            <p className="font-bold text-slate-900">{sch.students?.student_name}</p>
                            <p className="font-mono text-slate-400 text-[11px]">{sch.students?.cb_no}</p>
                          </td>
                          <td className="p-3">
                            <p className="font-semibold text-slate-800">{sch.supervisors?.name || "N/A"}</p>
                            <p className="text-[10px] text-slate-400">{sch.supervisors?.email || ""}</p>
                          </td>
                          <td className="p-3">
                            <p className="font-semibold text-slate-800">{sch.assessors?.name || "N/A"}</p>
                            <p className="text-[10px] text-slate-400">{sch.assessors?.email || ""}</p>
                          </td>
                          <td className="p-3">
                            <p className="font-semibold text-slate-800">
                              {sch.date ? formatVivaDate(sch.date) : "TBA"}
                            </p>
                            <p className="text-slate-500 text-[11px]">
                              {sch.start_time ? formatVivaTime(sch.start_time) : ""}
                              {sch.end_time ? ` – ${formatVivaTime(sch.end_time)}` : ""}
                            </p>
                          </td>
                          <td className="p-3">
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold ${
                              mode === "ONLINE" ? "bg-indigo-50 text-indigo-700" :
                              mode === "HYBRID" ? "bg-purple-50 text-purple-700" :
                              "bg-slate-100 text-slate-700"
                            }`}>
                              {mode === "ONLINE" ? <Video className="w-3 h-3" /> :
                               mode === "HYBRID" ? <Layers className="w-3 h-3" /> :
                               <MapPin className="w-3 h-3" />}
                              <span>{mode}</span>
                            </span>
                          </td>
                          <td className="p-3">
                            <span className={`px-2 py-0.5 rounded font-mono text-[11px] ${
                              !sch.venue || sch.venue === "TBA" ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-800"
                            }`}>
                              {sch.venue || "TBA"}
                            </span>
                          </td>
                          <td className="p-3">
                            {teamsUrl ? (
                              <a
                                href={teamsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800 font-semibold underline"
                              >
                                <span>Join Teams</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : mode !== "PHYSICAL" ? (
                              <span className="text-[11px] text-amber-600 font-medium">Provision on publish</span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="p-3 space-y-1">
                            {hasConf ? (
                              <div className="flex items-center gap-1 text-rose-700 bg-rose-50 px-2 py-0.5 rounded text-[11px] font-bold" title={sch.conflicts?.join("; ")}>
                                <AlertTriangle className="w-3 h-3 flex-shrink-0" />
                                <span className="truncate max-w-[120px]">{sch.conflicts?.[0] || "Conflict"}</span>
                              </div>
                            ) : sch.hasOutstandingResponses ? (
                              <div className="flex items-center gap-1 text-amber-700 bg-amber-50 px-2 py-0.5 rounded text-[11px] font-medium">
                                <Clock className="w-3 h-3" />
                                <span>Pending: {sch.supervisorStatus !== "CONFIRMED" ? "Sup" : ""}{sch.supervisorStatus !== "CONFIRMED" && sch.assessorStatus !== "CONFIRMED" ? " & " : ""}{sch.assessorStatus !== "CONFIRMED" ? "Ass" : ""}</span>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-[11px] font-semibold">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>Confirmed</span>
                              </div>
                            )}
                          </td>
                          <td className="p-3">
                            <VivaPublicationStatus schedule={sch} />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
