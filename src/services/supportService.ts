import type {
  SupportChatResponse,
  SupportFlowchart,
  SupportLanguage,
  SupportStep,
  SupportSuggestedAction,
} from '../types';
import { apiClient } from '../api/client';

export interface SupportActiveDataset {
  projectId: string;
  projectName: string;
  columns: string[];
  rows: Record<string, string>[];
  isArchived?: boolean;
}

export interface SupportAppContext {
  currentView: string;
  credits: number;
  projectCount: number;
  plan: string;
  recentError?: string;
  activeProjectName?: string;
  activeDatasetRowCount?: number;
  activeDatasetColumns?: string[];
}

export interface PreparedScreenshot {
  fileName: string;
  mimeType: string;
  fullBase64: string;
  compactThumbnail: string;
  sizeBytes: number;
}

const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024; // 5 MB

export function validateScreenshotFile(file: File): string | null {
  if (!file) return 'Please select a screenshot image.';
  if (!file.type.startsWith('image/')) {
    return `"${file.name}" is not an image. Please upload a PNG, JPG, WEBP, or GIF screenshot.`;
  }
  if (file.size === 0) {
    return `"${file.name}" is empty. Please choose a valid screenshot.`;
  }
  if (file.size > MAX_SCREENSHOT_BYTES) {
    return `"${file.name}" exceeds the 5 MB screenshot size limit.`;
  }
  return null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read screenshot image.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read screenshot file.'));
    reader.readAsDataURL(file);
  });
}

function createCompactThumbnail(dataUrl: string, maxWidth = 420): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxWidth / (img.width || maxWidth));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve('');
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', 0.65);
        resolve(compressed.length <= 85000 ? compressed : '');
      } catch {
        resolve('');
      }
    };
    img.onerror = () => resolve('');
    img.src = dataUrl;
  });
}

export async function prepareScreenshotForSupport(file: File): Promise<PreparedScreenshot> {
  const err = validateScreenshotFile(file);
  if (err) {
    throw new Error(err);
  }
  const fullBase64 = await readFileAsDataUrl(file);
  const compactThumbnail = await createCompactThumbnail(fullBase64);
  return {
    fileName: file.name || 'error-screenshot.png',
    mimeType: file.type || 'image/png',
    fullBase64,
    compactThumbnail,
    sizeBytes: file.size,
  };
}

export async function sendSupportChatMessage(
  params: {
    message: string;
    language: SupportLanguage;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    screenshotBase64?: string;
    screenshotMimeType?: string;
    appContext: SupportAppContext;
    activeDataset?: SupportActiveDataset | null;
  },
  options?: { onStatusUpdate?: (statusText: string) => void }
): Promise<SupportChatResponse> {
  const data = await apiClient.post<Partial<SupportChatResponse>>(
    '/api/support/chat',
    params,
    {
      maxRetries: 3,
      dedupeKey: '/api/support/chat',
      onStatusUpdate: options?.onStatusUpdate,
    }
  );

  return {
    reply: data.reply || '',
    detectedError: data.detectedError || '',
    rootCause: data.rootCause || '',
    severity: data.severity || 'info',
    steps: Array.isArray(data.steps) ? data.steps : [],
    flowchart: data.flowchart || null,
    suggestedActions: Array.isArray(data.suggestedActions) ? data.suggestedActions : [],
    needsAdminEscalation: Boolean(data.needsAdminEscalation),
    cleaningProposal: data.cleaningProposal ?? null,
  };
}

export function safeParseJson<T>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseSteps(raw: string): SupportStep[] {
  const parsed = safeParseJson<SupportStep[]>(raw, []);
  return Array.isArray(parsed) ? parsed : [];
}

export function parseFlowchart(raw: string): SupportFlowchart | null {
  const parsed = safeParseJson<SupportFlowchart | null>(raw, null);
  if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length < 2) return null;
  return parsed;
}

export function parseSuggestedActions(raw: string): SupportSuggestedAction[] {
  const parsed = safeParseJson<SupportSuggestedAction[]>(raw, []);
  return Array.isArray(parsed) ? parsed : [];
}

export const SUPPORT_UI_COPY: Record<
  SupportLanguage,
  {
    title: string;
    subtitle: string;
    placeholder: string;
    uploadScreenshot: string;
    contactAdmin: string;
    clearHistory: string;
    send: string;
    analyzing: string;
    welcomeTitle: string;
    welcomeBody: string;
    quickPrompts: Array<{ label: string; prompt: string }>;
    ticketsTab: string;
    chatTab: string;
    privacyNote: string;
    escalateBanner: string;
    detectedErrorLabel: string;
    rootCauseLabel: string;
    stepsLabel: string;
    suggestedLabel: string;
    ticketSubjectPlaceholder: string;
    ticketDescPlaceholder: string;
    submitTicket: string;
    ticketSubmitted: string;
  }
> = {
  en: {
    title: 'AI Smart Help & Support',
    subtitle: 'Instant troubleshooting, error screenshot analysis, flowcharts & admin support',
    placeholder: 'Ask a question, paste an error message, or drop/paste an error screenshot...',
    uploadScreenshot: 'Upload Error Screenshot',
    contactAdmin: 'Contact Admin',
    clearHistory: 'Clear History',
    send: 'Send',
    analyzing: 'Analyzing issue & generating solution...',
    welcomeTitle: 'How can DataClean AI Support help you today?',
    welcomeBody:
      'Ask anything about PDF/DOCX/Excel/CSV uploads, AI data cleaning, downloads, referrals, or project credits—or upload an error screenshot for instant diagnosis and a visual solution flowchart.',
    quickPrompts: [
      {
        label: 'Why can’t I create a new project? (0 credits)',
        prompt: 'Why am I blocked from creating a new project and how do I get more project credits? Include a flowchart.',
      },
      {
        label: 'Fix PDF / Excel upload or extraction error',
        prompt: 'My PDF or Excel file failed to upload or extract properly. Show step-by-step troubleshooting and a flowchart.',
      },
      {
        label: 'How do downloads (PDF, DOCX, XLSX, CSV) work?',
        prompt: 'Explain how to preview and download cleaned data as PDF, Word DOCX, Excel XLSX, and CSV on mobile and web.',
      },
      {
        label: 'Fix Firestore permission or sync error',
        prompt: 'I see a "Missing or insufficient permissions" error in the app. Explain the possible causes and step-by-step fixes with a diagram.',
      },
    ],
    ticketsTab: 'My Admin Tickets',
    chatTab: 'AI Support Chat',
    privacyNote: 'Private to your account · Saved securely in Cloud Firestore',
    escalateBanner: 'Still stuck? Send this issue directly to a DataClean AI administrator.',
    detectedErrorLabel: 'Detected Issue',
    rootCauseLabel: 'Why This Happens',
    stepsLabel: 'Step-by-Step Solution',
    suggestedLabel: 'Suggested Next Actions',
    ticketSubjectPlaceholder: 'Short summary (e.g. Unable to extract table from 4MB PDF)',
    ticketDescPlaceholder: 'Describe what happened, steps you tried, and what you expected...',
    submitTicket: 'Send to Admin',
    ticketSubmitted: 'Support ticket sent to DataClean AI administrators.',
  },
  hi: {
    title: 'AI स्मार्ट हेल्प और सपोर्ट',
    subtitle: 'तुरंत समाधान, एरर स्क्रीनशॉट विश्लेषण, फ्लोचार्ट और एडमिन सहायता',
    placeholder: 'अपना सवाल लिखें, एरर मैसेज पेस्ट करें, या एरर का स्क्रीनशॉट अपलोड करें...',
    uploadScreenshot: 'एरर स्क्रीनशॉट अपलोड करें',
    contactAdmin: 'एडमिन से संपर्क करें',
    clearHistory: 'हिस्ट्री साफ़ करें',
    send: 'भेजें',
    analyzing: 'समस्या का विश्लेषण और समाधान तैयार किया जा रहा है...',
    welcomeTitle: 'DataClean AI सपोर्ट आज आपकी कैसे मदद कर सकता है?',
    welcomeBody:
      'PDF/DOCX/Excel/CSV अपलोड, AI डेटा क्लीनिंग, डाउनलोड, रेफरल या प्रोजेक्ट क्रेडिट के बारे में पूछें—या तुरंत निदान और फ्लोचार्ट समाधान के लिए एरर स्क्रीनशॉट अपलोड करें।',
    quickPrompts: [
      {
        label: 'नया प्रोजेक्ट क्यों नहीं बन रहा? (0 क्रेडिट)',
        prompt: 'मेरा नया प्रोजेक्ट क्यों नहीं बन रहा है और मुझे अतिरिक्त प्रोजेक्ट क्रेडिट कैसे मिलेंगे? फ्लोचार्ट के साथ समझाएँ।',
      },
      {
        label: 'PDF / Excel अपलोड एरर ठीक करें',
        prompt: 'मेरी PDF या Excel फ़ाइल अपलोड या एक्सट्रैक्ट नहीं हो रही है। स्टेप-बाय-स्टेप समाधान और फ्लोचार्ट दिखाएँ।',
      },
      {
        label: 'PDF, DOCX, Excel, CSV डाउनलोड कैसे करें?',
        prompt: 'क्लीन किए गए डेटा का प्रिव्यू कैसे देखें और उसे PDF, Word DOCX, Excel XLSX और CSV में कैसे डाउनलोड करें?',
      },
      {
        label: 'परमिशन या सिंक एरर हल करें',
        prompt: 'ऐप में "Missing or insufficient permissions" एरर आ रहा है। इसके कारण और स्टेप-बाय-स्टेप समाधान डायग्राम के साथ बताएँ।',
      },
    ],
    ticketsTab: 'मेरे एडमिन टिकट',
    chatTab: 'AI सपोर्ट चैट',
    privacyNote: 'आपके खाते के लिए निजी · Cloud Firestore में सुरक्षित',
    escalateBanner: 'समस्या अभी भी हल नहीं हुई? सीधे DataClean AI एडमिन से संपर्क करें।',
    detectedErrorLabel: 'पहचानी गई समस्या',
    rootCauseLabel: 'संभावित कारण',
    stepsLabel: 'स्टेप-बाय-स्टेप समाधान',
    suggestedLabel: 'सुझाए गए अगले कदम',
    ticketSubjectPlaceholder: 'संक्षिप्त विषय (उदा. PDF से टेबल एक्सट्रैक्ट नहीं हो रही)',
    ticketDescPlaceholder: 'विस्तार से बताएँ कि क्या एरर आया और आपने क्या प्रयास किया...',
    submitTicket: 'एडमिन को भेजें',
    ticketSubmitted: 'आपका सपोर्ट टिकट DataClean AI एडमिन को भेज दिया गया है।',
  },
  bn: {
    title: 'AI স্মার্ট হেল্প ও সাপোর্ট',
    subtitle: 'তাৎক্ষণিক সমাধান, এরর স্ক্রিনশট বিশ্লেষণ, ফ্লোচার্ট ও অ্যাডমিন সহায়তা',
    placeholder: 'আপনার প্রশ্ন লিখুন, এরর মেসেজ পেস্ট করুন, অথবা এরর স্ক্রিনশট আপলোড করুন...',
    uploadScreenshot: 'এরর স্ক্রিনশট আপলোড',
    contactAdmin: 'অ্যাডমিনের সাথে যোগাযোগ',
    clearHistory: 'ইতিহাস মুছুন',
    send: 'পাঠান',
    analyzing: 'সমস্যা বিশ্লেষণ ও সমাধান তৈরি হচ্ছে...',
    welcomeTitle: 'DataClean AI সাপোর্ট আজ আপনাকে কীভাবে সাহায্য করতে পারে?',
    welcomeBody:
      'PDF/DOCX/Excel/CSV আপলোড, AI ডেটা ক্লিনিং, ডাউনলোড, রেফারেল বা প্রজেক্ট ক্রেডিট সম্পর্কে জিজ্ঞাসা করুন—অথবা তাৎক্ষণিক সমাধান ও ফ্লোচার্টের জন্য এরর স্ক্রিনশট আপলোড করুন।',
    quickPrompts: [
      {
        label: 'নতুন প্রজেক্ট তৈরি হচ্ছে না কেন? (0 ক্রেডিট)',
        prompt: 'কেন নতুন প্রজেক্ট তৈরি করা যাচ্ছে না এবং কীভাবে আরও প্রজেক্ট ক্রেডিট পাব? ফ্লোচার্টসহ বুঝিয়ে দিন।',
      },
      {
        label: 'PDF / Excel আপলোড এরর সমাধান',
        prompt: 'আমার PDF বা Excel ফাইল আপলোড বা এক্সট্র্যাক্ট হচ্ছে না। ধাপে ধাপে সমাধান এবং ফ্লোচার্ট দেখান।',
      },
      {
        label: 'PDF, DOCX, Excel, CSV ডাউনলোড নিয়ম',
        prompt: 'ক্লিন করা ডেটা কীভাবে প্রিভিউ করব এবং মোবাইল ও ওয়েবে PDF, Word DOCX, Excel XLSX ও CSV হিসেবে ডাউনলোড করব?',
      },
      {
        label: 'পারমিশন বা সিঙ্ক এরর ঠিক করুন',
        prompt: 'অ্যাপে "Missing or insufficient permissions" এরর দেখাচ্ছে। এর কারণ ও ধাপে ধাপে সমাধান ডায়াগ্রামসহ বলুন।',
      },
    ],
    ticketsTab: 'আমার অ্যাডমিন টিকিট',
    chatTab: 'AI সাপোর্ট চ্যাট',
    privacyNote: 'শুধুমাত্র আপনার অ্যাকাউন্টের জন্য ব্যক্তিগত · Cloud Firestore-এ সুরক্ষিত',
    escalateBanner: 'সমস্যা এখনও সমাধান হয়নি? সরাসরি DataClean AI অ্যাডমিনের সাথে যোগাযোগ করুন।',
    detectedErrorLabel: 'শনাক্তকৃত সমস্যা',
    rootCauseLabel: 'সম্ভাব্য কারণ',
    stepsLabel: 'ধাপে ধাপে সমাধান',
    suggestedLabel: 'প্রস্তাবিত পরবর্তী পদক্ষেপ',
    ticketSubjectPlaceholder: 'সংক্ষিপ্ত বিষয় (যেমন: PDF থেকে টেবিল এক্সট্র্যাক্ট হচ্ছে না)',
    ticketDescPlaceholder: 'কী এরর এসেছে এবং আপনি কী চেষ্টা করেছেন তা বিস্তারিত লিখুন...',
    submitTicket: 'অ্যাডমিনকে পাঠান',
    ticketSubmitted: 'আপনার সাপোর্ট টিকিট DataClean AI অ্যাডমিনের কাছে পাঠানো হয়েছে।',
  },
};
