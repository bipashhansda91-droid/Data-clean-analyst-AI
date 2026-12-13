import React from 'react';
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  FileText,
  FlaskConical,
  FolderKanban,
  Layers,
  Plus,
  UploadCloud,
  Wand2,
} from 'lucide-react';
import type { WorkflowKind } from '../utils/workflowTypes';
import type { DataProject } from '../types';

interface ClearDataProjectSwitcherProps {
  projects: DataProject[];
  selectedProject: DataProject;
  onSelectProject: (projectId: string) => void;
  onStartNewProject: (workflow: WorkflowKind) => void;
  onOpenAllProjects: () => void;
}

export function ClearDataProjectSwitcher({
  projects,
  selectedProject,
  onSelectProject,
  onStartNewProject,
  onOpenAllProjects,
}: ClearDataProjectSwitcherProps) {
  return (
    <div className="mb-5 bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 whitespace-nowrap">
          <Wand2 className="w-3.5 h-3.5 text-blue-600" />
          <span>Clear Data Workspace</span>
        </span>
        <span className="text-slate-300" aria-hidden="true">
          /
        </span>
        <select
          aria-label="Switch active project"
          value={selectedProject.id}
          onChange={(e) => onSelectProject(e.target.value)}
          className="min-h-[34px] max-w-[260px] px-2.5 py-1 text-xs font-medium text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:border-blue-500 focus:outline-none cursor-pointer truncate"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({(p.cleanedRowCount || 0).toLocaleString('en-US')} rows)
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenAllProjects}
          className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <FolderKanban className="w-3.5 h-3.5" />
          <span>All Projects</span>
        </button>
        <button
          type="button"
          onClick={() => onStartNewProject('clean')}
          className="min-h-[34px] px-3 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Dataset</span>
        </button>
      </div>
    </div>
  );
}

interface ClearDataHubViewProps {
  onStartWorkflow: (workflow: WorkflowKind) => void;
  onOpenSandbox: () => void;
  onOpenProjects: () => void;
  projectCount: number;
}

export function ClearDataHubView({
  onStartWorkflow,
  onOpenSandbox,
  onOpenProjects,
  projectCount,
}: ClearDataHubViewProps) {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Data Cleaning &amp; Structuring
          </p>
          <h1 className="mt-1 text-2xl sm:text-[28px] font-semibold tracking-tight text-slate-900">
            Clear Data
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Upload a file to clean duplicates, normalize fields, generate live analytics, and edit structured entries on one page.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {projectCount > 0 && (
            <button
              type="button"
              onClick={onOpenProjects}
              className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FolderKanban className="w-4 h-4 text-slate-500" />
              <span>Browse Projects</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onStartWorkflow('clean')}
            className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <UploadCloud className="w-4 h-4" />
            <span>Upload &amp; Clean File</span>
          </button>
        </div>
      </div>

      {/* Main 2-Column Balanced Workspace Hub */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: Primary Upload Dropzone Trigger */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Upload a Dataset to Begin
              </h2>
              <span className="text-xs font-mono text-slate-500">
                CSV · XLSX · PDF · DOCX · ZIP
              </span>
            </div>

            <button
              type="button"
              onClick={() => onStartWorkflow('clean')}
              className="mt-4 w-full rounded-xl border-2 border-dashed border-slate-300 hover:border-blue-500 bg-slate-50/70 hover:bg-blue-50/40 px-6 py-10 text-center transition-colors cursor-pointer group"
            >
              <div className="w-12 h-12 rounded-xl bg-white border border-slate-200 group-hover:border-blue-200 text-blue-600 flex items-center justify-center mx-auto">
                <UploadCloud className="w-6 h-6" />
              </div>
              <p className="mt-4 text-base font-semibold text-slate-900">
                Choose a file to clean, analyze, and enter data
              </p>
              <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
                Instant results appear immediately on the same page with reversible undo checkpoints and export to CSV, Excel, PDF, or Word.
              </p>
              <span className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium text-white bg-blue-600 group-hover:bg-blue-700 transition-colors">
                <span>Select File &amp; Start Cleaning</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </span>
            </button>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => onStartWorkflow('entry')}
              className="text-left px-3 py-2.5 rounded-lg border border-slate-200 hover:border-blue-300 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <FileText className="w-3.5 h-3.5 text-blue-600" />
                <span>Data Entry</span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">Extract PDFs &amp; invoices</p>
            </button>

            <button
              type="button"
              onClick={() => onStartWorkflow('analyst')}
              className="text-left px-3 py-2.5 rounded-lg border border-slate-200 hover:border-blue-300 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <BarChart3 className="w-3.5 h-3.5 text-blue-600" />
                <span>Data Analyst</span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">KPIs, charts &amp; insights</p>
            </button>

            <button
              type="button"
              onClick={() => onStartWorkflow('clean_analyst')}
              className="text-left px-3 py-2.5 rounded-lg border border-slate-200 hover:border-blue-300 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <Layers className="w-3.5 h-3.5 text-blue-600" />
                <span>Clean + Analyst</span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">Full end-to-end suite</p>
            </button>
          </div>
        </section>

        {/* Right: 3-Stage Pipeline Breakdown & Test Mode */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              What Happens After Upload
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Every uploaded file automatically runs through our three-stage workflow on the same screen.
            </p>

            <ol className="mt-5 space-y-4">
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-slate-900 text-white text-[11px] font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  01
                </span>
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Automatic Data Cleaning
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                    Removes exact duplicates, trims whitespace, normalizes dates and currency, and flags missing values with full before/after audit trails.
                  </p>
                </div>
              </li>

              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-slate-900 text-white text-[11px] font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  02
                </span>
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Instant Data Analyst View
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                    Generates data quality scores, column health metrics, distribution charts, and executive insights automatically.
                  </p>
                </div>
              </li>

              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-slate-900 text-white text-[11px] font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  03
                </span>
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Structured Data Entry &amp; Safe Reset
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                    Add or edit records inline with typed fields, clear working table data safely with Undo support, and export clean files.
                  </p>
                </div>
              </li>
            </ol>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Reversible Undo &amp; Cloud Autosave</span>
            </div>
            <button
              type="button"
              onClick={onOpenSandbox}
              className="min-h-[34px] px-3 py-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/80 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>Free Test Mode</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
