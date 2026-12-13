import React, { useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  getWorkflowMeta,
  resolveProjectWorkflow,
  stripWorkflowTag,
  type WorkflowKind,
} from '../utils/workflowTypes';
import type { DataProject } from '../types';

export type ProjectStatusFilter = 'all' | 'active' | 'completed' | 'archived';
export type ProjectModeFilter = 'all' | 'clean' | 'extract';
export type ProjectSortOption = 'updated' | 'created' | 'name';

interface ProjectsDirectoryViewProps {
  projects: DataProject[];
  filteredProjects: DataProject[];
  projectsLoading: boolean;
  projectSearch: string;
  onProjectSearchChange: (value: string) => void;
  statusFilter: ProjectStatusFilter;
  onStatusFilterChange: (value: ProjectStatusFilter) => void;
  modeFilter: ProjectModeFilter;
  onModeFilterChange: (value: ProjectModeFilter) => void;
  projectSort: ProjectSortOption;
  onProjectSortChange: (value: ProjectSortOption) => void;
  reopeningProjectId: string | null;
  onOpenStartProject: (workflow: WorkflowKind) => void;
  onOpenProjectWorkspace: (projectId: string) => void;
  onReopenProject: (project: DataProject) => void;
  onRequestRename: (project: DataProject) => void;
  onRequestDelete: (project: DataProject) => void;
  formatShortDate: (ts: DataProject['updatedAt']) => string;
  formatRelativeTime: (ts: DataProject['updatedAt']) => string;
}

function getWorkflowIcon(wf: WorkflowKind) {
  switch (wf) {
    case 'entry':
      return FileText;
    case 'analyst':
      return BarChart3;
    case 'clean_analyst':
      return Layers;
    case 'clean':
    default:
      return FileSpreadsheet;
  }
}

export function ProjectsDirectoryView({
  projects,
  filteredProjects,
  projectsLoading,
  projectSearch,
  onProjectSearchChange,
  statusFilter,
  onStatusFilterChange,
  modeFilter,
  onModeFilterChange,
  projectSort,
  onProjectSortChange,
  reopeningProjectId,
  onOpenStartProject,
  onOpenProjectWorkspace,
  onReopenProject,
  onRequestRename,
  onRequestDelete,
  formatShortDate,
  formatRelativeTime,
}: ProjectsDirectoryViewProps) {
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');

  const activeCount = projects.filter((p) => p.status === 'active').length;
  const completedCount = projects.filter((p) => p.status === 'completed').length;
  const archivedCount = projects.filter((p) => p.status === 'archived').length;
  const cleanCount = projects.filter((p) => p.mode === 'clean').length;
  const extractCount = projects.filter((p) => p.mode === 'extract').length;

  const filterSegments: Array<{
    id: string;
    label: string;
    count: number;
    isActive: boolean;
    onClick: () => void;
  }> = [
    {
      id: 'all',
      label: 'All',
      count: projects.length,
      isActive: statusFilter === 'all' && modeFilter === 'all',
      onClick: () => {
        onStatusFilterChange('all');
        onModeFilterChange('all');
      },
    },
    {
      id: 'clean',
      label: 'Excel / CSV',
      count: cleanCount,
      isActive: modeFilter === 'clean' && statusFilter === 'all',
      onClick: () => {
        onStatusFilterChange('all');
        onModeFilterChange('clean');
      },
    },
    {
      id: 'extract',
      label: 'PDF / Docs',
      count: extractCount,
      isActive: modeFilter === 'extract' && statusFilter === 'all',
      onClick: () => {
        onStatusFilterChange('all');
        onModeFilterChange('extract');
      },
    },
    {
      id: 'active',
      label: 'Active',
      count: activeCount,
      isActive: statusFilter === 'active',
      onClick: () => {
        onModeFilterChange('all');
        onStatusFilterChange('active');
      },
    },
    {
      id: 'completed',
      label: 'Completed',
      count: completedCount,
      isActive: statusFilter === 'completed',
      onClick: () => {
        onModeFilterChange('all');
        onStatusFilterChange('completed');
      },
    },
    {
      id: 'archived',
      label: 'Archived',
      count: archivedCount,
      isActive: statusFilter === 'archived',
      onClick: () => {
        onModeFilterChange('all');
        onStatusFilterChange('archived');
      },
    },
  ];

  const hasFiltersApplied =
    projectSearch.trim().length > 0 || statusFilter !== 'all' || modeFilter !== 'all';

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Project Directory
          </p>
          <h1 className="mt-1 text-2xl sm:text-[28px] font-semibold tracking-tight text-slate-900">
            Projects
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
            <span>{projects.length} total</span>
            <span aria-hidden="true">·</span>
            <span className="text-blue-700 font-medium">{activeCount} active</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-700 font-medium">{completedCount} completed</span>
            {archivedCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{archivedCount} archived</span>
              </>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onOpenStartProject('clean')}
          className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>New Project</span>
        </button>
      </div>

      {/* Unified Filter, Search, Sort & View Toggle Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Segmented Filters */}
          <div
            role="tablist"
            aria-label="Filter projects"
            className="flex items-center gap-1 overflow-x-auto pb-0.5 lg:pb-0"
          >
            {filterSegments.map((seg) => (
              <button
                key={seg.id}
                type="button"
                role="tab"
                aria-selected={seg.isActive}
                onClick={seg.onClick}
                className={`min-h-[34px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  seg.isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <span>{seg.label}</span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    seg.isActive ? 'text-slate-300' : 'text-slate-400'
                  }`}
                >
                  {seg.count}
                </span>
              </button>
            ))}
          </div>

          {/* Search, Sort & Table/Grid Toggle */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <div className="relative flex-1 sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={projectSearch}
                onChange={(e) => onProjectSearchChange(e.target.value)}
                aria-label="Filter projects by name or description"
                placeholder="Search projects..."
                className="w-full min-h-[36px] pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-blue-500 focus:outline-none"
              />
            </div>

            <select
              value={projectSort}
              onChange={(e) => onProjectSortChange(e.target.value as ProjectSortOption)}
              aria-label="Sort projects"
              className="min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg focus:border-blue-500 focus:outline-none cursor-pointer"
            >
              <option value="updated">Recently Updated</option>
              <option value="created">Newest First</option>
              <option value="name">Name (A–Z)</option>
            </select>

            <div
              className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 shrink-0"
              role="group"
              aria-label="Layout view"
            >
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-label="Table view"
                title="Table view"
                className={`min-h-[30px] px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  viewMode === 'table'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Table</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-label="Grid view"
                title="Grid view"
                className={`min-h-[30px] px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  viewMode === 'grid'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Grid</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Loading State */}
      {projectsLoading ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="divide-y divide-slate-100">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="px-5 py-4 flex items-center justify-between gap-4 animate-pulse">
                <div className="space-y-1.5 flex-1">
                  <div className="h-4 w-48 bg-slate-200 rounded" />
                  <div className="h-3 w-72 bg-slate-100 rounded" />
                </div>
                <div className="h-4 w-20 bg-slate-100 rounded" />
                <div className="h-8 w-24 bg-slate-100 rounded-lg" />
              </div>
            ))}
          </div>
        </div>
      ) : filteredProjects.length === 0 ? (
        /* Empty State */
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
            <FolderKanban className="w-5 h-5" />
          </div>
          <h2 className="mt-3.5 text-base font-semibold text-slate-900">
            {projects.length === 0 ? 'Create your first data project' : 'No matching projects'}
          </h2>
          <p className="mt-1 text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
            {projects.length === 0
              ? 'Upload CSV, Excel, PDF, Word, or ZIP files to run instant cleaning, data analysis, and structured data entry.'
              : 'Try adjusting your search query or switching back to All projects.'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2.5">
            {hasFiltersApplied && (
              <button
                type="button"
                onClick={() => {
                  onProjectSearchChange('');
                  onStatusFilterChange('all');
                  onModeFilterChange('all');
                }}
                className="min-h-[38px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
              >
                Reset Filters
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenStartProject('clean')}
              className="min-h-[38px] px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Start New Project</span>
            </button>
          </div>
        </div>
      ) : viewMode === 'table' ? (
        /* High-Density Enterprise Table View */
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Project</th>
                  <th className="py-3 px-3 whitespace-nowrap">Workflow</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Rows</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Fixes</th>
                  <th className="py-3 px-3 whitespace-nowrap">Status</th>
                  <th className="py-3 px-3 whitespace-nowrap">Updated</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredProjects.map((project) => {
                  const wfKind = resolveProjectWorkflow(project);
                  const wfMeta = getWorkflowMeta(wfKind);
                  const WfIcon = getWorkflowIcon(wfKind);
                  const statusTone =
                    project.status === 'completed'
                      ? 'text-emerald-700'
                      : project.status === 'archived'
                        ? 'text-slate-500'
                        : 'text-blue-700';

                  return (
                    <tr
                      key={project.id}
                      className="hover:bg-slate-50/80 transition-colors group"
                    >
                      <td className="py-3.5 px-4 max-w-[280px]">
                        <button
                          type="button"
                          onClick={() => onOpenProjectWorkspace(project.id)}
                          className="text-left block w-full cursor-pointer"
                        >
                          <p className="font-semibold text-slate-900 group-hover:text-blue-700 truncate transition-colors">
                            {project.name}
                          </p>
                          <p className="text-xs text-slate-500 truncate mt-0.5">
                            {stripWorkflowTag(project.description) ||
                              'Structured data cleaning & analysis workspace'}
                          </p>
                        </button>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                          <WfIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{wfMeta.shortLabel}</span>
                        </span>
                      </td>

                      <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums text-slate-800 whitespace-nowrap">
                        {(project.cleanedRowCount || 0).toLocaleString('en-US')}
                      </td>

                      <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {(project.issuesFixedCount || 0).toLocaleString('en-US')}
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span className={`text-xs font-medium capitalize ${statusTone}`}>
                          {project.status}
                        </span>
                      </td>

                      <td
                        className="py-3.5 px-3 text-xs text-slate-500 whitespace-nowrap"
                        title={formatShortDate(project.updatedAt)}
                      >
                        {formatRelativeTime(project.updatedAt)}
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenProjectWorkspace(project.id)}
                            className="min-h-[32px] px-2.5 py-1 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md inline-flex items-center gap-1 cursor-pointer"
                          >
                            <span>Open</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>

                          {(project.status === 'archived' || project.status === 'completed') && (
                            <button
                              type="button"
                              onClick={() => onReopenProject(project)}
                              disabled={reopeningProjectId === project.id}
                              title="Reopen project"
                              className="min-h-[32px] px-2 py-1 text-xs font-medium text-slate-700 hover:text-blue-700 bg-white hover:bg-blue-50 border border-slate-200 rounded-md inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                            >
                              {reopeningProjectId === project.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RotateCcw className="w-3.5 h-3.5" />
                              )}
                              <span className="hidden xl:inline">Reopen</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => onRequestRename(project)}
                            aria-label={`Rename ${project.name}`}
                            title="Rename project"
                            className="min-h-[32px] px-2 py-1 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onRequestDelete(project)}
                            aria-label={`Delete ${project.name}`}
                            title="Delete project"
                            className="min-h-[32px] px-2 py-1 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-2.5 bg-slate-50/70 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
            <span className="font-mono tabular-nums">
              Showing {filteredProjects.length} of {projects.length} project
              {projects.length === 1 ? '' : 's'}
            </span>
            <span>Click any project row to open in Clear Data</span>
          </div>
        </div>
      ) : (
        /* Clean 2-Column Card Grid View */
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredProjects.map((project) => {
            const wfKind = resolveProjectWorkflow(project);
            const wfMeta = getWorkflowMeta(wfKind);
            const WfIcon = getWorkflowIcon(wfKind);
            const statusTone =
              project.status === 'completed'
                ? 'text-emerald-700'
                : project.status === 'archived'
                  ? 'text-slate-500'
                  : 'text-blue-700';

            return (
              <div
                key={project.id}
                className="bg-white border border-slate-200 hover:border-slate-300 rounded-xl p-5 flex flex-col justify-between transition-colors"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenProjectWorkspace(project.id)}
                        className="text-left text-base font-semibold text-slate-900 hover:text-blue-700 truncate block max-w-full transition-colors cursor-pointer"
                      >
                        {project.name}
                      </button>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <WfIcon className="w-3.5 h-3.5 text-slate-400" />
                          <span>{wfMeta.shortLabel}</span>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className={`font-medium capitalize ${statusTone}`}>
                          {project.status}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatShortDate(project.updatedAt)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onRequestRename(project)}
                        aria-label={`Rename ${project.name}`}
                        title="Rename"
                        className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRequestDelete(project)}
                        aria-label={`Delete ${project.name}`}
                        title="Delete"
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {stripWorkflowTag(project.description) && (
                    <p className="mt-2.5 text-xs text-slate-600 line-clamp-2 leading-relaxed">
                      {stripWorkflowTag(project.description)}
                    </p>
                  )}
                </div>

                <div className="mt-4 pt-3.5 border-t border-slate-100 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-slate-600">
                    <span>
                      <strong className="text-slate-900">
                        {(project.cleanedRowCount || 0).toLocaleString('en-US')}
                      </strong>{' '}
                      rows
                    </span>
                    <span className="text-slate-300">|</span>
                    <span>
                      <strong className="text-slate-900">
                        {(project.issuesFixedCount || 0).toLocaleString('en-US')}
                      </strong>{' '}
                      fixes
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {(project.status === 'archived' || project.status === 'completed') && (
                      <button
                        type="button"
                        onClick={() => onReopenProject(project)}
                        disabled={reopeningProjectId === project.id}
                        className="min-h-[34px] px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-blue-700 bg-white hover:bg-blue-50 border border-slate-200 rounded-lg inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                      >
                        {reopeningProjectId === project.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" />
                        )}
                        <span>Reopen</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenProjectWorkspace(project.id)}
                      className="min-h-[34px] px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>Open</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
