import type {
  AdminPlanConfig,
  PublicPlanConfig,
  SaasPlanId,
} from '../src/shared/saasPlans.ts';

/**
 * Server-only default SaaS plan configurations including PRIVATE internal AI cost budgets.
 * NEVER import this module from frontend browser code (src/*).
 */
export const DEFAULT_ADMIN_PLANS: Record<SaasPlanId, AdminPlanConfig> = {
  free: {
    id: 'free',
    name: 'Free',
    tagline: 'Try AI data cleaning with 1 free file',
    monthlyPriceUsd: 0,
    billingInterval: 'free',
    monthlyInputTokens: 10_000,
    monthlyOutputTokens: 2_000,
    dailyFileLimit: null,
    monthlyFileLimit: 1,
    isPopular: false,
    allowPdfDocxExport: false,
    maxFileSizeMb: 10,
    aiCostBudgetUsd: null,
    aiProcessingPaused: false,
    features: [
      '1 File Total (One-Time Allowance)',
      'Refer a Friend (2 Files Used) → +1 Bonus File',
      'Basic Data Cleaning & Analysis',
      'Duplicate Detection',
      'CSV and Excel Upload',
    ],
  },
  day_pass: {
    id: 'day_pass',
    name: 'Pay Per File',
    tagline: 'Pay once, process one file. Pay again for your next file.',
    monthlyPriceUsd: 5,
    billingInterval: 'day',
    monthlyInputTokens: 10_000,
    monthlyOutputTokens: 2_000,
    dailyFileLimit: 1,
    monthlyFileLimit: null,
    isPopular: false,
    allowPdfDocxExport: false,
    maxFileSizeMb: 10,
    aiCostBudgetUsd: 1,
    aiProcessingPaused: false,
    features: [
      '$5 USD One-Time Payment Per File',
      'No Subscription — Never Auto-Renewed',
      'AI Cleaning, Analysis & Before/After Preview',
      'CSV and Excel Upload & Secure Download',
      'Pay Again Only When You Need Another File',
    ],
  },
  small: {
    id: 'small',
    name: 'Small',
    tagline: 'Daily data cleaning for solo analysts',
    monthlyPriceUsd: 99,
    billingInterval: 'month',
    monthlyInputTokens: 10_000,
    monthlyOutputTokens: 2_000,
    dailyFileLimit: 2,
    monthlyFileLimit: null,
    isPopular: false,
    allowPdfDocxExport: false,
    maxFileSizeMb: 10,
    aiCostBudgetUsd: 10,
    aiProcessingPaused: false,
    features: [
      'Standard Data Cleaning',
      'Error Detection',
      'Duplicate Detection',
      'Standard Data Analysis',
      'Standard Reports',
      'CSV and Excel Upload',
    ],
  },
  medium: {
    id: 'medium',
    name: 'Medium',
    tagline: 'Advanced cleaning, analysis & PDF/DOCX exports',
    monthlyPriceUsd: 299,
    billingInterval: 'month',
    monthlyInputTokens: 100_000,
    monthlyOutputTokens: 10_000,
    dailyFileLimit: 2,
    monthlyFileLimit: null,
    isPopular: true,
    allowPdfDocxExport: true,
    maxFileSizeMb: 10,
    aiCostBudgetUsd: 40,
    aiProcessingPaused: false,
    features: [
      'Advanced Data Cleaning',
      'Missing Data Analysis',
      'Data Transformation',
      'Advanced Data Analysis',
      'Detailed Reports',
      'PDF and DOCX Export',
    ],
  },
  long: {
    id: 'long',
    name: 'Long',
    tagline: 'Deep AI analysis for large operational datasets',
    monthlyPriceUsd: 599,
    billingInterval: 'month',
    monthlyInputTokens: 500_000,
    monthlyOutputTokens: 50_000,
    dailyFileLimit: 2,
    monthlyFileLimit: null,
    isPopular: false,
    allowPdfDocxExport: true,
    maxFileSizeMb: 10,
    aiCostBudgetUsd: 100,
    aiProcessingPaused: false,
    features: [
      'Large Dataset Processing',
      'Advanced Data Cleaning',
      'Deep AI Analysis',
      'Data Transformation',
      'Detailed Analytics',
      'Professional Reports',
      'PDF and DOCX Export',
    ],
  },
  very_long: {
    id: 'very_long',
    name: 'Very Long',
    tagline: 'Enterprise-scale datasets & premium batch analytics',
    monthlyPriceUsd: 999,
    billingInterval: 'month',
    monthlyInputTokens: 1_000_000,
    monthlyOutputTokens: 100_000,
    dailyFileLimit: 2,
    monthlyFileLimit: null,
    isPopular: false,
    allowPdfDocxExport: true,
    maxFileSizeMb: 10,
    aiCostBudgetUsd: 300,
    aiProcessingPaused: false,
    features: [
      'Very Large Dataset Processing',
      'Advanced Batch Processing',
      'Deep AI Analysis',
      'Advanced Data Transformation',
      'Detailed Data Analytics',
      'Premium Reports',
      'PDF and DOCX Export',
    ],
  },
};

/**
 * Strips all private internal operating budget & cost fields before sending plans to public/user endpoints.
 */
export function toPublicPlanConfig(plan: AdminPlanConfig): PublicPlanConfig {
  return {
    id: plan.id,
    name: plan.name,
    tagline: plan.tagline,
    monthlyPriceUsd: plan.monthlyPriceUsd,
    billingInterval: plan.billingInterval,
    monthlyInputTokens: plan.monthlyInputTokens,
    monthlyOutputTokens: plan.monthlyOutputTokens,
    dailyFileLimit: plan.dailyFileLimit,
    monthlyFileLimit: plan.monthlyFileLimit,
    isPopular: plan.isPopular,
    features: [...plan.features],
    allowPdfDocxExport: plan.allowPdfDocxExport,
    maxFileSizeMb: plan.maxFileSizeMb,
  };
}

/**
 * Server-only Gemini API token pricing rates (USD per 1M tokens) for actual backend AI expense tracking.
 * Never shipped to the browser bundle.
 */
const MODEL_PRICING_PER_MILLION: Record<string, { input: number; output: number }> = {
  'gemini-4-hydrogen': { input: 0.30, output: 2.50 },
  'gemini-3.1-flash-lite': { input: 0.10, output: 0.40 },
  'gemini-4-neon': { input: 1.25, output: 10.00 },
  'gemini-4-carbon': { input: 2.50, output: 15.00 },
  'gemini-4-argon': { input: 1.25, output: 10.00 },
};

export function calculateAiCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const safeIn = Math.max(0, Math.floor(inputTokens || 0));
  const safeOut = Math.max(0, Math.floor(outputTokens || 0));
  const rates = MODEL_PRICING_PER_MILLION[model] || MODEL_PRICING_PER_MILLION['gemini-4-hydrogen'];
  const cost = (safeIn / 1_000_000) * rates.input + (safeOut / 1_000_000) * rates.output;
  return Number(cost.toFixed(6));
}
