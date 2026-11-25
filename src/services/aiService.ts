import type {
  CleaningResult,
  CustomAnalysisResult,
  ExtractionResult,
  SupportLanguage,
  TransformResult,
} from '../types';
import { apiClient } from '../api/client';

export interface AiRequestOptions {
  onStatusUpdate?: (statusText: string) => void;
}

export async function runAiDataCleaning(
  params: {
    rawData: string;
    instructions?: string;
    options: {
      deduplicate: boolean;
      standardizeDates: boolean;
      normalizeContacts: boolean;
      fixCasing: boolean;
      flagMissing: boolean;
    };
  },
  requestOptions?: AiRequestOptions
): Promise<CleaningResult> {
  return apiClient.post<CleaningResult>('/api/ai/clean', params, {
    maxRetries: 3,
    dedupeKey: '/api/ai/clean',
    onStatusUpdate: requestOptions?.onStatusUpdate,
  });
}

export async function runAiDataExtraction(
  params: {
    unstructuredText?: string;
    targetColumns: string[];
    instructions?: string;
    imageBase64?: string;
    imageMimeType?: string;
  },
  requestOptions?: AiRequestOptions
): Promise<ExtractionResult> {
  return apiClient.post<ExtractionResult>('/api/ai/extract', params, {
    maxRetries: 3,
    dedupeKey: '/api/ai/extract',
    onStatusUpdate: requestOptions?.onStatusUpdate,
  });
}

export async function runAiTableTransform(
  params: {
    columns: string[];
    rows: Record<string, string>[];
    prompt: string;
  },
  requestOptions?: AiRequestOptions
): Promise<TransformResult> {
  return apiClient.post<TransformResult>('/api/ai/transform', params, {
    maxRetries: 3,
    dedupeKey: '/api/ai/transform',
    onStatusUpdate: requestOptions?.onStatusUpdate,
  });
}

export async function runCustomInstructionAnalysis(
  params: {
    instructions: string;
    language: SupportLanguage;
    fileName?: string;
    fileType?: string;
    rawText?: string;
    currentColumns?: string[];
    currentRows?: Record<string, string>[];
  },
  requestOptions?: AiRequestOptions
): Promise<CustomAnalysisResult> {
  return apiClient.post<CustomAnalysisResult>('/api/ai/analyze-custom-instructions', params, {
    maxRetries: 3,
    dedupeKey: '/api/ai/analyze-custom-instructions',
    onStatusUpdate: requestOptions?.onStatusUpdate,
  });
}
