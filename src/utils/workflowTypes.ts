import type { DataProject, ProjectMode } from '../types';

export type WorkflowKind = 'entry' | 'clean' | 'analyst' | 'clean_analyst';

export interface WorkflowOptionMeta {
  id: WorkflowKind;
  title: string;
  shortLabel: string;
  firestoreMode: ProjectMode;
  tagline: string;
  description: string;
  highlights: string[];
  accentBg: string;
  accentText: string;
  accentBorder: string;
}

export const WORKFLOW_OPTIONS: WorkflowOptionMeta[] = [
  {
    id: 'entry',
    title: 'Data Entry',
    shortLabel: 'Data Entry',
    firestoreMode: 'extract',
    tagline: 'Upload Excel/CSV or enter structured records manually',
    description:
      'Enter data manually or import spreadsheets & documents, auto-detect column types, flag missing/invalid cells, edit inline, and export.',
    highlights: [
      'Manual grid entry + Excel/CSV/PDF upload',
      'Automatic column & data type detection',
      'Missing & invalid value alerts + Excel/CSV export',
    ],
    accentBg: 'bg-sky-50',
    accentText: 'text-sky-700',
    accentBorder: 'border-sky-200',
  },
  {
    id: 'clean',
    title: 'Data Cleaning',
    shortLabel: 'Data Cleaning',
    firestoreMode: 'clean',
    tagline: 'Detect duplicates, fix missing values & standardize formats',
    description:
      'Automatically detect duplicates, missing cells, bad dates/numbers, and inconsistent formatting with Before/After diff and Undo/Redo.',
    highlights: [
      'Review & approve/reject every suggested fix',
      'Side-by-side Before & After cell highlighting',
      'Undo, Redo & original file protection',
    ],
    accentBg: 'bg-blue-50',
    accentText: 'text-blue-700',
    accentBorder: 'border-blue-200',
  },
  {
    id: 'analyst',
    title: 'Data Analyst',
    shortLabel: 'Data Analyst',
    firestoreMode: 'clean',
    tagline: 'Real statistics, interactive charts & verified insights',
    description:
      'Inspect uploaded datasets, calculate exact totals, averages, min/max & medians, build Bar/Line/Pie/Comparison charts, and export reports.',
    highlights: [
      'Exact computed stats — never fabricated',
      'Interactive Bar, Line, Pie & Comparison charts',
      'Plain-language report export to PDF, Excel & CSV',
    ],
    accentBg: 'bg-violet-50',
    accentText: 'text-violet-700',
    accentBorder: 'border-violet-200',
  },
  {
    id: 'clean_analyst',
    title: 'Data Cleaning + Data Analyst',
    shortLabel: 'Clean + Analyst',
    firestoreMode: 'clean',
    tagline: 'Complete 9-step end-to-end clean & analyze pipeline',
    description:
      'Upload once → analyze original data → review & approve cleaning → re-analyze cleaned data → generate charts, insights & final export.',
    highlights: [
      'Guided 9-step pipeline from raw file to report',
      'Original dataset stays untouched & comparable',
      'Quality Score (0–100), charts & custom export',
    ],
    accentBg: 'bg-indigo-50',
    accentText: 'text-indigo-700',
    accentBorder: 'border-indigo-200',
  },
];

const WORKFLOW_TAG_PREFIX = '[WF:';
const WORKFLOW_TAG_REGEX = /^\[WF:(entry|clean|analyst|clean_analyst)\]\s*/;

export function getWorkflowMeta(kind: WorkflowKind): WorkflowOptionMeta {
  return WORKFLOW_OPTIONS.find((w) => w.id === kind) || WORKFLOW_OPTIONS[1];
}

export function mapWorkflowToFirestoreMode(kind: WorkflowKind): ProjectMode {
  return kind === 'entry' ? 'extract' : 'clean';
}

/**
 * Encodes the extended 4-workflow identifier safely inside the Firestore-validated
 * `description` string (max 500 chars) so existing `firestore.rules` (`mode in ['clean','extract']`)
 * and all existing projects remain 100% compatible without breaking migrations.
 */
export function encodeWorkflowDescription(kind: WorkflowKind, rawDescription: string): string {
  const cleaned = stripWorkflowTag(rawDescription).trim();
  const tag = `${WORKFLOW_TAG_PREFIX}${kind}]`;
  const combined = cleaned ? `${tag} ${cleaned}` : tag;
  return combined.slice(0, 500);
}

export function stripWorkflowTag(description?: string | null): string {
  if (!description) return '';
  return description.replace(WORKFLOW_TAG_REGEX, '').trim();
}

export function resolveProjectWorkflow(
  project: Pick<DataProject, 'mode' | 'description'>
): WorkflowKind {
  const match = (project.description || '').match(WORKFLOW_TAG_REGEX);
  if (match && match[1]) {
    return match[1] as WorkflowKind;
  }
  return project.mode === 'extract' ? 'entry' : 'clean';
}
