import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'user' | 'admin';
export type PlanTier = 'free' | 'day_pass' | 'small' | 'medium' | 'long' | 'very_long' | 'pro' | 'enterprise';
export type ProjectMode = 'clean' | 'extract';
export type ProjectStatus = 'active' | 'completed' | 'archived';
export type AuditAction =
  | 'project_created'
  | 'referral_verified'
  | 'admin_credit_grant'
  | 'admin_plan_change'
  | 'admin_role_change';

export type SupportedFileType = 'pdf' | 'doc' | 'docx' | 'txt' | 'csv' | 'xlsx' | 'zip' | 'json';
export type ProjectFileStatus = 'uploaded' | 'cleaned';

// Blueprint-synced volumetric constraints (verbatim from firebase-blueprint.json & firestore.rules)
export const BLUEPRINT_LIMITS = {
  DISPLAY_NAME_MAX: 100,
  PHOTO_URL_MAX: 500,
  PROJECT_NAME_MAX: 120,
  PROJECT_DESC_MAX: 500,
  RAW_DATA_PREVIEW_MAX: 50000,
  CLEANING_SUMMARY_MAX: 2000,
  MAX_COLUMNS: 30,
  MAX_COLUMN_NAME_LEN: 80,
  MAX_CLEANED_ROWS: 200,
  AUDIT_DETAILS_MAX: 300,
  FILE_NAME_MAX: 200,
  MIME_TYPE_MAX: 120,
  MAX_FILE_SIZE_BYTES: 10 * 1024 * 1024, // 10 MB
  EXTRACTED_TEXT_MAX: 60000,
  MAX_SHEETS: 20,
  ALLOWED_EXTENSIONS: ['.pdf', '.doc', '.docx', '.txt', '.csv', '.xlsx', '.xls', '.zip', '.json'] as const,
  REFERRAL_CODE_REGEX: /^[A-Z0-9]{6,12}$/,
  ID_REGEX: /^[a-zA-Z0-9_-]{1,128}$/,
  INITIAL_FREE_CREDITS: 2,
  REFERRAL_REWARD_CREDITS: 2,
  BOOTSTRAPPED_ADMIN_EMAIL: 'bipashhansda91@gmail.com',
} as const;

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  role: UserRole;
  plan: PlanTier;
  credits: number;
  totalProjectsCreated: number;
  referralCode: string;
  referredBy: string;
  referralCount: number;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface ReferralCodeIndex {
  code: string;
  referrerUid: string;
  referrerName: string;
  createdAt: Timestamp | null;
}

export interface ReferralRecord {
  refereeUid: string;
  refereeEmail: string;
  referrerUid: string;
  referralCode: string;
  creditsAwarded: number;
  status: 'verified';
  createdAt: Timestamp | null;
}

export interface DataProject {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  mode: ProjectMode;
  status: ProjectStatus;
  columns: string[];
  rawRowCount: number;
  cleanedRowCount: number;
  issuesFixedCount: number;
  rawDataPreview: string;
  cleanedRows: Record<string, string>[];
  cleaningSummary: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  targetUid: string;
  action: AuditAction;
  details: string;
  creditDelta: number;
  createdAt: Timestamp | null;
}

export interface CleaningChange {
  rowIndex: number;
  column: string;
  before: string;
  after: string;
  reason: string;
}

export interface CleaningStats {
  originalRows: number;
  cleanedRows: number;
  duplicatesRemoved: number;
  fieldsNormalized: number;
  missingFlagged: number;
}

export interface CleaningResult {
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  changes: CleaningChange[];
  stats: CleaningStats;
}

export interface ExtractionResult {
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  extractedCount: number;
}

export interface TransformResult {
  columns: string[];
  rows: Record<string, string>[];
  summary: string;
  modifiedCells: number;
}

export interface CustomColumnChange {
  action: 'renamed' | 'removed' | 'added' | 'kept';
  originalName: string;
  newName: string;
  reason: string;
}

export interface CustomAnalysisStats {
  originalRows: number;
  proposedRows: number;
  duplicatesRemoved: number;
  cellsModified: number;
  columnsAdded: number;
  columnsRemoved: number;
  columnsRenamed: number;
  spellingFixed: number;
  sortedAlphabetically: boolean;
}

export interface CustomAnalysisResult {
  understoodInstructions: string[];
  summary: string;
  columns: string[];
  rows: Record<string, string>[];
  columnChanges: CustomColumnChange[];
  changes: CleaningChange[];
  stats: CustomAnalysisStats;
  originalColumns: string[];
  originalRows: Record<string, string>[];
}

export interface ProjectFile {
  id: string;
  projectId: string;
  ownerId: string;
  fileName: string;
  fileType: SupportedFileType;
  mimeType: string;
  fileSize: number;
  sheetNames: string[];
  extractedText: string;
  extractedRowCount: number;
  extractedColCount: number;
  status: ProjectFileStatus;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface ParsedFileResponse {
  fileName: string;
  fileType: SupportedFileType;
  mimeType: string;
  fileSize: number;
  sheetNames: string[];
  extractedText: string;
  columns: string[];
  rows: Record<string, string>[];
  extractedRowCount: number;
  summary: string;
}

export type SupportLanguage = 'en' | 'hi' | 'bn';
export type SupportSeverity = 'info' | 'warning' | 'critical';
export type SupportTicketStatus = 'open' | 'in_review' | 'resolved';

export interface SupportStep {
  title: string;
  detail: string;
}

export interface SupportFlowchartNode {
  id: string;
  label: string;
  kind: 'start' | 'step' | 'decision' | 'error' | 'success';
}

export interface SupportFlowchartEdge {
  from: string;
  to: string;
  label?: string;
}

export interface SupportFlowchart {
  title: string;
  nodes: SupportFlowchartNode[];
  edges: SupportFlowchartEdge[];
}

export type SupportActionType =
  | 'followup'
  | 'navigate_dashboard'
  | 'navigate_referrals'
  | 'navigate_pricing'
  | 'upload_screenshot'
  | 'contact_admin';

export interface SupportSuggestedAction {
  label: string;
  prompt?: string;
  actionType: SupportActionType;
}

export interface SupportCleaningProposal {
  command: string;
  summary: string;
  beforeColumns: string[];
  beforeRows: Record<string, string>[];
  afterColumns: string[];
  afterRows: Record<string, string>[];
  duplicatesRemoved: number;
  cellsModified: number;
  changes: CleaningChange[];
}

export interface SupportChatResponse {
  reply: string;
  detectedError: string;
  rootCause: string;
  severity: SupportSeverity;
  steps: SupportStep[];
  flowchart: SupportFlowchart | null;
  suggestedActions: SupportSuggestedAction[];
  needsAdminEscalation: boolean;
  cleaningProposal?: SupportCleaningProposal | null;
}

export interface SupportMessageRecord {
  id: string;
  ownerId: string;
  role: 'user' | 'assistant';
  language: SupportLanguage;
  text: string;
  screenshotName: string;
  screenshotPreview: string;
  detectedError: string;
  rootCause: string;
  severity: SupportSeverity;
  stepsJson: string;
  flowchartJson: string;
  suggestedActionsJson: string;
  needsAdminEscalation: boolean;
  createdAt: Timestamp | null;
}

export interface SupportTicket {
  id: string;
  ownerId: string;
  userEmail: string;
  userName: string;
  language: SupportLanguage;
  subject: string;
  description: string;
  errorContext: string;
  status: SupportTicketStatus;
  adminResponse: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}
