import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  FileArchive,
  FileSpreadsheet,
  FileText,
  FileType2,
  Languages,
  Loader2,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Table2,
  Undo2,
  X,
} from 'lucide-react';
import { runCustomInstructionAnalysis } from '../services/aiService';
import type { ExportFormat } from '../services/exportService';
import type {
  CustomAnalysisResult,
  ProjectFile,
  SupportLanguage,
} from '../types';

interface CustomInstructionsPanelProps {
  isArchived: boolean;
  files: ProjectFile[];
  selectedFileId: string | null;
  onSelectFileId: (fileId: string | null) => void;
  currentColumns: string[];
  currentRows: Record<string, string>[];
  rawInput: string;
  exportingFormat: ExportFormat | null;
  onApplyProposedChanges: (
    result: CustomAnalysisResult,
    sourceFile: ProjectFile | null
  ) => Promise<void>;
  onDownloadFormat: (format: ExportFormat) => Promise<void>;
  onDownloadPreviewData?: (
    format: ExportFormat,
    previewData: {
      columns: string[];
      rows: Record<string, string>[];
      summary: string;
      rawRowCount?: number;
      issuesFixedCount?: number;
    }
  ) => Promise<void>;
  onErrorDetected?: (msg: string) => void;
  onOpenSupportWithError?: (msg: string) => void;
  autoRunRequest?: {
    id: number;
    fileId: string | null;
    instruction: string;
  } | null;
}

interface LocalizedCopy {
  heading: string;
  subheading: string;
  textboxLabel: string;
  placeholder: string;
  sourceLabel: string;
  workspaceOption: string;
  originalSafeNote: string;
  examplesLabel: string;
  analyzeBtn: string;
  analyzingBtn: string;
  clearBtn: string;
  previewHeading: string;
  understoodHeading: string;
  columnChangesHeading: string;
  tabDiff: string;
  tabCleaned: string;
  tabOriginal: string;
  applyBtn: string;
  applyingBtn: string;
  cancelBtn: string;
  makeAnotherChangeBtn: string;
  extraChangeTitle: string;
  extraChangePlaceholder: string;
  extraChangeSubmitBtn: string;
  extraChangeRunningBtn: string;
  undoLastChangeBtn: string;
  appliedBanner: string;
  downloadLabel: string;
  noSourceWarning: string;
  examples: Array<{ label: string; instruction: string }>;
}

const CUSTOM_UI_COPY: Record<SupportLanguage, LocalizedCopy> = {
  en: {
    heading: 'Tell AI What Changes You Want',
    subheading:
      'Write custom data cleaning instructions in English, Hindi, or Bengali. Preview every proposed change before applying.',
    textboxLabel: 'Tell AI What Changes You Want',
    placeholder:
      'Example: Remove duplicate rows, replace missing values with "NA", fix spelling mistakes, rename "Cust_Nm" to "Customer Name", remove the "Notes" column, change dates to DD/MM/YYYY, and sort rows alphabetically by Name.',
    sourceLabel: 'File / Data Source to Analyze',
    workspaceOption: 'Current Workspace Dataset',
    originalSafeNote: 'Original uploaded file is never modified.',
    examplesLabel: 'Click an example instruction to add it:',
    analyzeBtn: 'Analyze File',
    analyzingBtn: 'Analyzing File...',
    clearBtn: 'Clear',
    previewHeading: 'Preview of Proposed Changes',
    understoodHeading: 'Instructions AI Understood',
    columnChangesHeading: 'Proposed Column Changes',
    tabDiff: 'Changes Diff',
    tabCleaned: 'Cleaned Data Preview',
    tabOriginal: 'Original Data (Untouched)',
    applyBtn: 'Apply Changes',
    applyingBtn: 'Applying Changes...',
    cancelBtn: 'Cancel Changes',
    makeAnotherChangeBtn: 'Make Another Change',
    extraChangeTitle: 'Ask for Extra Changes (Updates Preview)',
    extraChangePlaceholder:
      'Type any extra change on top of this preview — e.g. "City alag, PIN code alag", "Sort by Name A-Z", "Remove Phone column", or "Make all cities Title Case".',
    extraChangeSubmitBtn: 'Update Preview',
    extraChangeRunningBtn: 'Updating Preview...',
    undoLastChangeBtn: 'Undo Last Change',
    appliedBanner:
      'Custom changes applied to your cleaned dataset. Your original uploaded file remains completely untouched.',
    downloadLabel: 'Download Cleaned File:',
    noSourceWarning:
      'Upload a PDF, DOC, DOCX, XLSX, CSV, TXT, or ZIP file above (or load sample data below) before clicking Analyze File.',
    examples: [
      { label: 'Remove duplicate rows', instruction: 'Remove duplicate rows.' },
      {
        label: 'Replace missing values',
        instruction: 'Replace missing values with "NA".',
      },
      {
        label: 'Correct spelling mistakes',
        instruction: 'Correct spelling mistakes across all text columns.',
      },
      {
        label: 'Change column names',
        instruction: 'Change column names to clear, standard Title Case headers.',
      },
      {
        label: 'Remove unwanted columns',
        instruction: 'Remove unwanted empty or unnecessary columns.',
      },
      {
        label: 'Change date formats',
        instruction: 'Change all date formats to DD/MM/YYYY.',
      },
      {
        label: 'Sort alphabetically',
        instruction: 'Organize data in alphabetical order (A to Z).',
      },
      {
        label: 'Split City & PIN Code (City Alag, PIN Alag)',
        instruction: 'Split City and PIN Code into separate new columns (City alag, PIN code alag).',
      },
      {
        label: 'Split City, State & PIN from Address',
        instruction:
          'Split the city, state, and PIN code from the address column into new separate columns.',
      },
    ],
  },
  hi: {
    heading: 'Tell AI What Changes You Want (AI को बताएं क्या बदलाव चाहिए)',
    subheading:
      'हिंदी, बांग्ला या अंग्रेज़ी में अपने डेटा क्लीनिंग निर्देश लिखें। लागू करने से पहले सभी प्रस्तावित बदलावों का प्रीव्यू देखें।',
    textboxLabel: 'Tell AI What Changes You Want — AI को बताएं कि आप क्या बदलाव चाहते हैं',
    placeholder:
      'उदाहरण: डुप्लिकेट रो हटाएं, खाली/MISSING मानों को "NA" से बदलें, स्पेलिंग की गलतियाँ ठीक करें, कॉलम के नाम बदलें, अनावश्यक कॉलम हटाएं, तारीख का फॉर्मेट DD/MM/YYYY करें, और डेटा को वर्णमाला क्रम (A-Z) में व्यवस्थित करें।',
    sourceLabel: 'विश्लेषण के लिए फ़ाइल / डेटा स्रोत चुनें',
    workspaceOption: 'वर्तमान वर्कस्पेस डेटासेट',
    originalSafeNote: 'मूल (Original) अपलोड की गई फ़ाइल कभी नहीं बदली जाती।',
    examplesLabel: 'उदाहरण निर्देश जोड़ने के लिए क्लिक करें:',
    analyzeBtn: 'Analyze File (फ़ाइल विश्लेषण करें)',
    analyzingBtn: 'फ़ाइल का विश्लेषण हो रहा है...',
    clearBtn: 'साफ़ करें',
    previewHeading: 'प्रस्तावित बदलावों का प्रीव्यू (Proposed Changes)',
    understoodHeading: 'AI ने ये निर्देश समझे',
    columnChangesHeading: 'प्रस्तावित कॉलम बदलाव',
    tabDiff: 'बदलावों की तुलना (Diff)',
    tabCleaned: 'क्लीन डेटा प्रीव्यू',
    tabOriginal: 'मूल डेटा (अपरिवर्तित)',
    applyBtn: 'Apply Changes (बदलाव लागू करें)',
    applyingBtn: 'बदलाव लागू हो रहे हैं...',
    cancelBtn: 'Cancel Changes (रद्द करें)',
    makeAnotherChangeBtn: 'एक और बदलाव करें',
    extraChangeTitle: 'अतिरिक्त बदलाव बताएं (प्रीव्यू अपडेट होगा)',
    extraChangePlaceholder:
      'इस प्रीव्यू में कोई अतिरिक्त बदलाव लिखें — जैसे "शहर अलग, पिन कोड अलग", "नाम A-Z में सजाएं", या "Phone कॉलम हटाएं"।',
    extraChangeSubmitBtn: 'प्रीव्यू अपडेट करें',
    extraChangeRunningBtn: 'प्रीव्यू अपडेट हो रहा है...',
    undoLastChangeBtn: 'पिछला बदलाव वापस लें',
    appliedBanner:
      'कस्टम बदलाव आपके क्लीन डेटासेट पर लागू हो गए हैं। आपकी मूल फ़ाइल पूरी तरह सुरक्षित और अपरिवर्तित है।',
    downloadLabel: 'क्लीन फ़ाइल डाउनलोड करें:',
    noSourceWarning:
      'विश्लेषण से पहले ऊपर PDF, DOC, DOCX, XLSX, CSV, TXT या ZIP फ़ाइल अपलोड करें।',
    examples: [
      { label: 'डुप्लिकेट रो हटाएं', instruction: 'डुप्लिकेट रो हटाएं।' },
      {
        label: 'खाली मान बदलें',
        instruction: 'खाली और MISSING मानों को "NA" से बदलें।',
      },
      {
        label: 'स्पेलिंग ठीक करें',
        instruction: 'सभी टेक्स्ट कॉलम में स्पेलिंग की गलतियाँ ठीक करें।',
      },
      {
        label: 'कॉलम के नाम बदलें',
        instruction: 'कॉलम के नाम साफ़ और मानक शीर्षकों में बदलें।',
      },
      {
        label: 'अनावश्यक कॉलम हटाएं',
        instruction: 'अनावश्यक या खाली कॉलम हटाएं।',
      },
      {
        label: 'तारीख फॉर्मेट बदलें',
        instruction: 'सभी तारीखों का फॉर्मेट DD/MM/YYYY में बदलें।',
      },
      {
        label: 'वर्णमाला क्रम (A-Z)',
        instruction: 'डेटा को वर्णमाला क्रम (A से Z) में व्यवस्थित करें।',
      },
      {
        label: 'शहर अलग, पिन कोड अलग',
        instruction: 'शहर (City) और पिन कोड (PIN Code) को अलग-अलग नए कॉलम में विभाजित करें।',
      },
      {
        label: 'पते से शहर, राज्य और पिन कोड अलग करें',
        instruction:
          'एड्रेस कॉलम से शहर (City), राज्य (State) और पिन कोड (PIN Code) को नए अलग कॉलम में विभाजित करें।',
      },
    ],
  },
  bn: {
    heading: 'Tell AI What Changes You Want (AI-কে বলুন কী পরিবর্তন চান)',
    subheading:
      'বাংলা, হিন্দি বা ইংরেজিতে আপনার ডেটা ক্লিনিং নির্দেশ লিখুন। প্রয়োগ করার আগে সব প্রস্তাবিত পরিবর্তনের প্রিভিউ দেখুন।',
    textboxLabel: 'Tell AI What Changes You Want — AI-কে বলুন আপনি কী পরিবর্তন চান',
    placeholder:
      'উদাহরণ: ডুপ্লিকেট সারি মুছে দিন, খালি/MISSING মানগুলো "NA" দিয়ে পরিবর্তন করুন, বানান ভুল ঠিক করুন, কলামের নাম পরিবর্তন করুন, অপ্রয়োজনীয় কলাম মুছুন, তারিখের ফরম্যাট DD/MM/YYYY করুন এবং ডেটা বর্ণানুক্রমে (A-Z) সাজান।',
    sourceLabel: 'বিশ্লেষণের জন্য ফাইল / ডেটা উৎস বেছে নিন',
    workspaceOption: 'বর্তমান ওয়ার্কস্পেস ডেটাসেট',
    originalSafeNote: 'মূল (Original) আপলোড করা ফাইল কখনোই পরিবর্তন করা হয় না।',
    examplesLabel: 'উদাহরণ নির্দেশ যোগ করতে ক্লিক করুন:',
    analyzeBtn: 'Analyze File (ফাইল বিশ্লেষণ করুন)',
    analyzingBtn: 'ফাইল বিশ্লেষণ করা হচ্ছে...',
    clearBtn: 'মুছুন',
    previewHeading: 'প্রস্তাবিত পরিবর্তনের প্রিভিউ (Proposed Changes)',
    understoodHeading: 'AI যে নির্দেশগুলো বুঝেছে',
    columnChangesHeading: 'প্রস্তাবিত কলাম পরিবর্তন',
    tabDiff: 'পরিবর্তনের তুলনা (Diff)',
    tabCleaned: 'ক্লিন ডেটা প্রিভিউ',
    tabOriginal: 'মূল ডেটা (অপরিবর্তিত)',
    applyBtn: 'Apply Changes (পরিবর্তন প্রয়োগ করুন)',
    applyingBtn: 'পরিবর্তন প্রয়োগ হচ্ছে...',
    cancelBtn: 'Cancel Changes (বাতিল করুন)',
    makeAnotherChangeBtn: 'আরও পরিবর্তন করুন',
    extraChangeTitle: 'অতিরিক্ত পরিবর্তন লিখুন (প্রিভিউ আপডেট হবে)',
    extraChangePlaceholder:
      'এই প্রিভিউয়ের ওপর আরও কোনো পরিবর্তন লিখুন — যেমন "শহর আলাদা, পিন কোড আলাদা", "নাম A-Z অনুযায়ী সাজান", বা "Phone কলাম মুছুন"।',
    extraChangeSubmitBtn: 'প্রিভিউ আপডেট করুন',
    extraChangeRunningBtn: 'প্রিভিউ আপডেট হচ্ছে...',
    undoLastChangeBtn: 'আগের পরিবর্তন ফিরিয়ে আনুন',
    appliedBanner:
      'কাস্টম পরিবর্তনগুলো আপনার ক্লিন ডেটাসেটে প্রয়োগ করা হয়েছে। আপনার মূল ফাইলটি সম্পূর্ণ অপরিবর্তিত রয়েছে।',
    downloadLabel: 'ক্লিন ফাইল ডাউনলোড করুন:',
    noSourceWarning:
      'বিশ্লেষণের আগে উপরে PDF, DOC, DOCX, XLSX, CSV, TXT অথবা ZIP ফাইল আপলোড করুন।',
    examples: [
      { label: 'ডুপ্লিকেট সারি মুছুন', instruction: 'ডুপ্লিকেট সারি মুছে দিন।' },
      {
        label: 'খালি মান পরিবর্তন করুন',
        instruction: 'খালি এবং MISSING মানগুলো "NA" দিয়ে পরিবর্তন করুন।',
      },
      {
        label: 'বানান ভুল ঠিক করুন',
        instruction: 'সব টেক্সট কলামের বানান ভুল ঠিক করুন।',
      },
      {
        label: 'কলামের নাম পরিবর্তন করুন',
        instruction: 'কলামের নাম পরিষ্কার এবং স্ট্যান্ডার্ড শিরোনামে পরিবর্তন করুন।',
      },
      {
        label: 'অপ্রয়োজনীয় কলাম মুছুন',
        instruction: 'অপ্রয়োজনীয় বা খালি কলাম মুছে দিন।',
      },
      {
        label: 'তারিখ ফরম্যাট বদলান',
        instruction: 'সব তারিখের ফরম্যাট DD/MM/YYYY-এ পরিবর্তন করুন।',
      },
      {
        label: 'বর্ণানুক্রমে সাজান (A-Z)',
        instruction: 'ডেটা বর্ণানুক্রমে (A থেকে Z) সাজিয়ে নিন।',
      },
      {
        label: 'শহর আলাদা, পিন কোড আলাদা',
        instruction: 'শহর (City) এবং পিন কোড (PIN Code) আলাদা নতুন কলামে ভাগ করুন।',
      },
      {
        label: 'ঠিকানা থেকে শহর, রাজ্য ও পিন কোড আলাদা করুন',
        instruction:
          'ঠিকানা (Address) কলাম থেকে শহর (City), রাজ্য (State) এবং পিন কোড (PIN Code) আলাদা নতুন কলামে ভাগ করুন।',
      },
    ],
  },
};

export function CustomInstructionsPanel({
  isArchived,
  files,
  selectedFileId,
  onSelectFileId,
  currentColumns,
  currentRows,
  rawInput,
  exportingFormat,
  onApplyProposedChanges,
  onDownloadFormat,
  onDownloadPreviewData,
  onErrorDetected,
  onOpenSupportWithError,
  autoRunRequest,
}: CustomInstructionsPanelProps) {
  const [language, setLanguage] = useState<SupportLanguage>('en');
  const [instructions, setInstructions] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [preview, setPreview] = useState<CustomAnalysisResult | null>(null);
  const [previewHistory, setPreviewHistory] = useState<CustomAnalysisResult[]>([]);
  const [extraChangeHistory, setExtraChangeHistory] = useState<string[]>([]);
  const [showExtraChangeBox, setShowExtraChangeBox] = useState(false);
  const [extraChangeInput, setExtraChangeInput] = useState('');
  const [isApplyingExtraChange, setIsApplyingExtraChange] = useState(false);
  const [previewTab, setPreviewTab] = useState<'diff' | 'cleaned' | 'original'>('diff');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [appliedInfo, setAppliedInfo] = useState<string | null>(null);

  const copy = CUSTOM_UI_COPY[language];

  const selectedFile = useMemo(
    () => files.find((f) => f.id === selectedFileId) || null,
    [files, selectedFileId]
  );

  const lastAutoRunIdRef = useRef<number>(0);

  // If the previously selected file was deleted, fall back cleanly to workspace dataset
  useEffect(() => {
    if (selectedFileId && !files.some((f) => f.id === selectedFileId)) {
      onSelectFileId(null);
    }
  }, [files, selectedFileId, onSelectFileId]);

  const hasAvailableSource = Boolean(
    selectedFile || (currentColumns.length > 0 && currentRows.length > 0) || rawInput.trim().length > 0
  );

  const runAnalysisForSource = async (
    instructionText: string,
    targetFile: ProjectFile | null
  ) => {
    if (isArchived) return;
    if (!instructionText.trim()) {
      setErrorMsg(
        'Please describe the changes you want in the "Tell AI What Changes You Want" text box.'
      );
      return;
    }

    const canRun = Boolean(
      targetFile || (currentColumns.length > 0 && currentRows.length > 0) || rawInput.trim().length > 0
    );
    if (!canRun) {
      setErrorMsg(copy.noSourceWarning);
      return;
    }

    setIsAnalyzing(true);
    setErrorMsg(null);
    setAppliedInfo(null);

    try {
      const payload = targetFile
        ? {
            instructions: instructionText.trim(),
            language,
            fileName: targetFile.fileName,
            fileType: targetFile.fileType,
            rawText: targetFile.extractedText,
          }
        : {
            instructions: instructionText.trim(),
            language,
            fileName: 'Workspace Dataset',
            fileType: currentRows.length > 0 ? 'table' : 'text',
            rawText: currentRows.length === 0 ? rawInput : undefined,
            currentColumns: currentRows.length > 0 ? currentColumns : undefined,
            currentRows: currentRows.length > 0 ? currentRows : undefined,
          };

      const result = await runCustomInstructionAnalysis(payload);
      setPreview(result);
      setPreviewHistory([]);
      setExtraChangeHistory([]);
      setShowExtraChangeBox(false);
      setExtraChangeInput('');
      setPreviewTab(result.changes.length > 0 ? 'diff' : 'cleaned');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to analyze the file with custom instructions.';
      setErrorMsg(msg);
      if (onErrorDetected) onErrorDetected(msg);
    } finally {
      setIsAnalyzing(false);
    }
  };

  useEffect(() => {
    if (!autoRunRequest || autoRunRequest.id === lastAutoRunIdRef.current || isArchived) return;
    lastAutoRunIdRef.current = autoRunRequest.id;
    setInstructions(autoRunRequest.instruction);
    const targetFile = autoRunRequest.fileId
      ? files.find((f) => f.id === autoRunRequest.fileId) || null
      : null;
    void runAnalysisForSource(autoRunRequest.instruction, targetFile);
  }, [autoRunRequest, files, isArchived]);

  const handleAppendExample = (snippet: string) => {
    setInstructions((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return snippet;
      if (trimmed.toLowerCase().includes(snippet.toLowerCase())) return prev;
      return `${trimmed}\n${snippet}`;
    });
  };

  const handleAnalyzeFile = async () => {
    await runAnalysisForSource(instructions, selectedFile);
  };

  const handleRunExtraChange = async () => {
    if (!preview || isArchived) return;
    const extra = extraChangeInput.trim();
    if (!extra) {
      setErrorMsg('Please type the extra change you want to make before clicking Update Preview.');
      return;
    }

    setIsApplyingExtraChange(true);
    setErrorMsg(null);
    try {
      const nextResult = await runCustomInstructionAnalysis({
        instructions: extra,
        language,
        fileName: selectedFile?.fileName || 'Workspace Dataset',
        fileType: 'table',
        currentColumns: preview.columns,
        currentRows: preview.rows,
      });

      // Keep untouched original file columns/rows intact across multiple extra change rounds
      const mergedResult: CustomAnalysisResult = {
        ...nextResult,
        originalColumns:
          preview.originalColumns.length > 0 ? preview.originalColumns : nextResult.originalColumns,
        originalRows:
          preview.originalRows.length > 0 ? preview.originalRows : nextResult.originalRows,
        stats: {
          ...nextResult.stats,
          originalRows: preview.stats.originalRows || nextResult.stats.originalRows,
        },
      };

      setPreviewHistory((prev) => [...prev, preview]);
      setExtraChangeHistory((prev) => [...prev, extra]);
      setPreview(mergedResult);
      setExtraChangeInput('');
      setPreviewTab(mergedResult.changes.length > 0 ? 'diff' : 'cleaned');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to apply the extra change to the preview.';
      setErrorMsg(msg);
      if (onErrorDetected) onErrorDetected(msg);
    } finally {
      setIsApplyingExtraChange(false);
    }
  };

  const handleUndoExtraChange = () => {
    if (previewHistory.length === 0) return;
    const previous = previewHistory[previewHistory.length - 1];
    setPreview(previous);
    setPreviewHistory((prev) => prev.slice(0, -1));
    setExtraChangeHistory((prev) => prev.slice(0, -1));
    setErrorMsg(null);
  };

  const handleApplyChanges = async () => {
    if (!preview || isArchived) return;
    setIsApplying(true);
    setErrorMsg(null);
    try {
      await onApplyProposedChanges(preview, selectedFile);
      setAppliedInfo(copy.appliedBanner);
      setPreview(null);
      setPreviewHistory([]);
      setExtraChangeHistory([]);
      setShowExtraChangeBox(false);
      setExtraChangeInput('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to apply proposed changes.';
      setErrorMsg(msg);
      if (onErrorDetected) onErrorDetected(msg);
    } finally {
      setIsApplying(false);
    }
  };

  const handleCancelChanges = () => {
    setPreview(null);
    setPreviewHistory([]);
    setExtraChangeHistory([]);
    setShowExtraChangeBox(false);
    setExtraChangeInput('');
    setErrorMsg(null);
  };

  const activeColumnChanges = useMemo(
    () => (preview?.columnChanges || []).filter((c) => c.action !== 'kept'),
    [preview]
  );

  return (
    <section
      aria-labelledby="custom-instructions-heading"
      className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5"
    >
      {/* Header + Multilingual Switcher */}
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-4 border-b border-slate-100">
        <div className="min-w-0">
          <h2
            id="custom-instructions-heading"
            className="text-base sm:text-lg font-semibold text-slate-900"
          >
            {copy.heading}
          </h2>
          <p className="mt-1 text-xs sm:text-sm text-slate-600">{copy.subheading}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-start">
          <Languages className="w-4 h-4 text-slate-400 shrink-0" />
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                { id: 'en', label: 'English' },
                { id: 'hi', label: 'हिन्दी' },
                { id: 'bn', label: 'বাংলা' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setLanguage(opt.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  language === opt.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Source Selector + Original File Immutability Guarantee */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 min-w-0">
          <label
            htmlFor="custom-source-select"
            className="text-xs font-medium text-slate-600 whitespace-nowrap"
          >
            {copy.sourceLabel}:
          </label>
          <select
            id="custom-source-select"
            value={selectedFileId || '__workspace__'}
            onChange={(e) => {
              const val = e.target.value;
              onSelectFileId(val === '__workspace__' ? null : val);
              setPreview(null);
            }}
            className="min-h-[38px] px-3 py-1.5 text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none max-w-full sm:max-w-sm cursor-pointer"
          >
            <option value="__workspace__">
              {copy.workspaceOption} ({currentRows.length} rows)
            </option>
            {files.map((f) => (
              <option key={f.id} value={f.id}>
                {f.fileName} ({f.fileType.toUpperCase()}
                {f.extractedRowCount > 0 ? ` · ${f.extractedRowCount} rows` : ''})
              </option>
            ))}
          </select>
        </div>

        <div className="inline-flex items-center gap-1.5 text-xs text-emerald-800 shrink-0">
          <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{copy.originalSafeNote}</span>
        </div>
      </div>

      {/* Large Custom Instructions Textarea */}
      {!isArchived && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="custom-cleaning-instructions"
              className="text-xs sm:text-sm font-semibold text-slate-800"
            >
              {copy.textboxLabel}
            </label>
            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span className="font-mono tabular-nums">{instructions.length}/4000</span>
              {instructions.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => setInstructions('')}
                  className="text-slate-500 hover:text-slate-900 underline cursor-pointer"
                >
                  {copy.clearBtn}
                </button>
              )}
            </div>
          </div>

          <textarea
            id="custom-cleaning-instructions"
            rows={5}
            maxLength={4000}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={copy.placeholder}
            className="w-full p-4 text-sm leading-relaxed bg-slate-50 border border-slate-300 rounded-xl text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 focus:outline-none resize-y min-h-[132px]"
          />

          {/* Quick-Add Example Instructions */}
          <div className="space-y-2">
            <p className="text-xs text-slate-500">{copy.examplesLabel}</p>
            <div className="flex flex-wrap items-center gap-2">
              {copy.examples.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => handleAppendExample(ex.instruction)}
                  className="min-h-[34px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-blue-50 hover:text-blue-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  + {ex.label}
                </button>
              ))}
            </div>
          </div>

          {/* Primary Analyze File Action Row */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            {!hasAvailableSource ? (
              <p className="text-xs text-amber-800">{copy.noSourceWarning}</p>
            ) : (
              <p className="text-xs text-slate-500">
                Supports English, हिन्दी &amp; বাংলা instructions · Non-destructive preview before applying
              </p>
            )}

            <button
              type="button"
              disabled={isAnalyzing || !instructions.trim() || !hasAvailableSource}
              onClick={() => void handleAnalyzeFile()}
              className="min-h-[44px] px-5 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
            >
              {isAnalyzing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{copy.analyzingBtn}</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>{copy.analyzeBtn}</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Error Alert with One-Click AI Support */}
      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 flex-1 min-w-[200px]">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenSupportWithError && (
              <button
                type="button"
                onClick={() => onOpenSupportWithError(errorMsg)}
                className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md whitespace-nowrap cursor-pointer"
              >
                Troubleshoot with AI
              </button>
            )}
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-xs font-medium underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Post-Apply Confirmation + Instant 5-Format Download Bar (PDF, DOCX, XLSX, CSV, ZIP) */}
      {appliedInfo && currentRows.length > 0 && (
        <div
          role="status"
          className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-3"
        >
          <div className="flex items-start justify-between gap-3 text-sm text-emerald-900">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <span className="font-medium">{appliedInfo}</span>
            </div>
            <button
              type="button"
              onClick={() => setAppliedInfo(null)}
              aria-label="Dismiss confirmation"
              className="text-emerald-700 hover:text-emerald-950 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-emerald-200/70">
            <span className="text-xs font-medium text-emerald-900 inline-flex items-center gap-1.5 mr-1">
              <Download className="w-3.5 h-3.5" />
              <span>{copy.downloadLabel}</span>
            </span>
            {(
              [
                { id: 'pdf', label: 'PDF', icon: FileText },
                { id: 'docx', label: 'DOCX', icon: FileType2 },
                { id: 'xlsx', label: 'XLSX', icon: FileSpreadsheet },
                { id: 'csv', label: 'CSV', icon: Table2 },
                { id: 'zip', label: 'ZIP', icon: FileArchive },
              ] as const
            ).map((fmt) => {
              const Icon = fmt.icon;
              const isBusy = exportingFormat === fmt.id;
              return (
                <button
                  key={fmt.id}
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => void onDownloadFormat(fmt.id)}
                  className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-emerald-300 hover:bg-emerald-100 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                >
                  {isBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Icon className="w-3.5 h-3.5" />
                  )}
                  <span>{fmt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Proposed Changes Preview Panel (Shown BEFORE Applying) */}
      {preview && (
        <div className="pt-5 border-t border-slate-200 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">{copy.previewHeading}</h3>
              <p className="mt-1 text-sm text-slate-700">{preview.summary}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {previewHistory.length > 0 && (
                <button
                  type="button"
                  disabled={isApplying || isApplyingExtraChange}
                  onClick={handleUndoExtraChange}
                  className="min-h-[44px] px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Undo2 className="w-4 h-4" />
                  <span>{copy.undoLastChangeBtn}</span>
                </button>
              )}
              <button
                type="button"
                disabled={isApplying || isApplyingExtraChange}
                onClick={() => setShowExtraChangeBox((v) => !v)}
                className="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{copy.makeAnotherChangeBtn}</span>
              </button>
              <button
                type="button"
                disabled={isApplying || isApplyingExtraChange}
                onClick={handleCancelChanges}
                className="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>{copy.cancelBtn}</span>
              </button>
              <button
                type="button"
                disabled={isApplying || isApplyingExtraChange}
                onClick={() => void handleApplyChanges()}
                className="min-h-[44px] px-5 py-2 text-xs sm:text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
              >
                {isApplying ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{copy.applyingBtn}</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>{copy.applyBtn}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Ask for Extra Changes / Make Another Change Box (Iterates directly on Preview) */}
          {showExtraChangeBox && (
            <div className="p-4 rounded-xl bg-slate-50 border border-blue-200 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="extra-change-input"
                  className="text-xs sm:text-sm font-semibold text-slate-900"
                >
                  {copy.extraChangeTitle}
                </label>
                <button
                  type="button"
                  onClick={() => setShowExtraChangeBox(false)}
                  aria-label="Close extra changes box"
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {extraChangeHistory.length > 0 && (
                <div className="text-xs text-slate-600 space-y-1">
                  <p className="font-medium text-slate-700">
                    Extra changes applied in this preview ({extraChangeHistory.length}):
                  </p>
                  <ol className="list-decimal list-inside space-y-0.5 text-slate-600">
                    {extraChangeHistory.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ol>
                </div>
              )}

              <textarea
                id="extra-change-input"
                rows={3}
                maxLength={2000}
                value={extraChangeInput}
                onChange={(e) => setExtraChangeInput(e.target.value)}
                placeholder={copy.extraChangePlaceholder}
                className="w-full p-3 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 focus:outline-none resize-y"
              />

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    {
                      label: 'City Alag, PIN Alag',
                      val: 'Split City and PIN Code into separate new columns (City alag, PIN code alag).',
                    },
                    { label: 'Sort A–Z', val: 'Organize rows in alphabetical order (A to Z).' },
                    {
                      label: 'Replace Empty → NA',
                      val: 'Replace all missing or empty cells with "NA".',
                    },
                  ].map((quick) => (
                    <button
                      key={quick.label}
                      type="button"
                      onClick={() =>
                        setExtraChangeInput((prev) =>
                          prev.trim() ? `${prev.trim()}\n${quick.val}` : quick.val
                        )
                      }
                      className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-blue-50 hover:text-blue-700 rounded-md whitespace-nowrap cursor-pointer"
                    >
                      + {quick.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={isApplyingExtraChange || !extraChangeInput.trim()}
                  onClick={() => void handleRunExtraChange()}
                  className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {isApplyingExtraChange ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{copy.extraChangeRunningBtn}</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4" />
                      <span>{copy.extraChangeSubmitBtn}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* 4-Column Proposed Impact Metrics (Tabular Numerals) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">Rows (Original → Proposed)</p>
              <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
                {preview.stats.originalRows} → {preview.stats.proposedRows}
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">Duplicates Removed</p>
              <p className="mt-1 text-lg font-bold font-mono tabular-nums text-blue-700">
                {preview.stats.duplicatesRemoved}
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">Cells Modified / Spelling</p>
              <p className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-700">
                {preview.stats.cellsModified}
                {preview.stats.spellingFixed > 0 ? ` (${preview.stats.spellingFixed} spelling)` : ''}
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">Columns Changed</p>
              <p className="mt-1 text-base sm:text-lg font-bold font-mono tabular-nums text-slate-900">
                {preview.stats.columnsAdded > 0 && (
                  <span className="text-emerald-700">+{preview.stats.columnsAdded} added · </span>
                )}
                {preview.stats.columnsRenamed} renamed · {preview.stats.columnsRemoved} removed
              </p>
            </div>
          </div>

          {/* Understood Instructions & Column Changes */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {preview.understoodInstructions.length > 0 && (
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                <p className="text-xs font-semibold text-slate-800">{copy.understoodHeading}</p>
                <ol className="space-y-1.5 text-xs sm:text-sm text-slate-700 list-decimal list-inside">
                  {preview.understoodInstructions.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </div>
            )}

            {activeColumnChanges.length > 0 && (
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                <p className="text-xs font-semibold text-slate-800">{copy.columnChangesHeading}</p>
                <ul className="space-y-1.5 text-xs text-slate-700">
                  {activeColumnChanges.map((colChg, idx) => (
                    <li key={idx} className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`font-semibold uppercase text-[11px] ${
                          colChg.action === 'removed'
                            ? 'text-red-700'
                            : colChg.action === 'renamed'
                              ? 'text-blue-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {colChg.action}:
                      </span>
                      <span className="font-mono text-slate-900">
                        {colChg.action === 'renamed'
                          ? `${colChg.originalName} → ${colChg.newName}`
                          : colChg.action === 'removed'
                            ? colChg.originalName
                            : colChg.newName}
                      </span>
                      {colChg.reason && (
                        <span className="text-slate-500">· {colChg.reason}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Preview Tabs: Diff | Cleaned Table | Untouched Original */}
          <div className="space-y-3">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
              <button
                type="button"
                onClick={() => setPreviewTab('diff')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  previewTab === 'diff'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {copy.tabDiff} ({preview.changes.length})
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab('cleaned')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  previewTab === 'cleaned'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {copy.tabCleaned} ({preview.rows.length} rows)
              </button>
              {preview.originalRows.length > 0 && (
                <button
                  type="button"
                  onClick={() => setPreviewTab('original')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    previewTab === 'original'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {copy.tabOriginal} ({preview.originalRows.length} rows)
                </button>
              )}
            </div>

            {previewTab === 'diff' && (
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                {preview.changes.length === 0 ? (
                  <div className="p-6 text-center text-xs sm:text-sm text-slate-500">
                    Structural or row-level organization proposed. Switch to &quot;{copy.tabCleaned}&quot; to inspect the full proposed table before applying.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-[360px]">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Row</th>
                          <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Column</th>
                          <th className="py-2.5 px-3 font-semibold">Before (Original)</th>
                          <th className="py-2.5 px-3 font-semibold">After (Proposed)</th>
                          <th className="py-2.5 px-3 font-semibold">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {preview.changes.map((chg, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 font-mono tabular-nums text-slate-500">
                              #{chg.rowIndex}
                            </td>
                            <td className="py-2 px-3 font-medium text-slate-800 whitespace-nowrap">
                              {chg.column}
                            </td>
                            <td className="py-2 px-3 font-mono text-red-700 bg-red-50/50 break-words max-w-[200px]">
                              {chg.before || '(empty)'}
                            </td>
                            <td className="py-2 px-3 font-mono text-emerald-800 bg-emerald-50/50 font-medium break-words max-w-[200px]">
                              {chg.after || '(removed)'}
                            </td>
                            <td className="py-2 px-3 text-slate-600">{chg.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {previewTab === 'cleaned' && (
              <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[380px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-900 text-white">
                    <tr>
                      <th className="py-2.5 px-3 font-mono font-medium w-10">#</th>
                      {preview.columns.map((col, idx) => (
                        <th key={`${col}-${idx}`} className="py-2.5 px-3 font-semibold whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white">
                    {preview.rows.slice(0, 60).map((row, rIdx) => (
                      <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-400">
                          {rIdx + 1}
                        </td>
                        {preview.columns.map((col, cIdx) => (
                          <td
                            key={`${col}-${cIdx}`}
                            className="py-2 px-3 text-slate-800 whitespace-nowrap max-w-[240px] truncate"
                            title={row[col] ?? ''}
                          >
                            {row[col] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {preview.rows.length > 60 && (
                  <p className="px-3 py-2 text-xs text-slate-500 font-mono tabular-nums bg-slate-50 border-t border-slate-200">
                    Showing first 60 of {preview.rows.length} proposed rows.
                  </p>
                )}
              </div>
            )}

            {previewTab === 'original' && preview.originalRows.length > 0 && (
              <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[380px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-100 text-slate-700 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3 font-mono font-medium w-10">#</th>
                      {preview.originalColumns.map((col, idx) => (
                        <th key={`${col}-${idx}`} className="py-2.5 px-3 font-semibold whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {preview.originalRows.slice(0, 60).map((row, rIdx) => (
                      <tr key={rIdx}>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-400">
                          {rIdx + 1}
                        </td>
                        {preview.originalColumns.map((col, cIdx) => (
                          <td
                            key={`${col}-${cIdx}`}
                            className="py-2 px-3 text-slate-600 whitespace-nowrap max-w-[240px] truncate"
                          >
                            {row[col] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Direct Download Bar Right From Preview (PDF, DOCX, XLSX, CSV, ZIP) */}
          {onDownloadPreviewData && preview.rows.length > 0 && (
            <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <span className="text-xs sm:text-sm font-medium text-slate-900 inline-flex items-center gap-2">
                <Download className="w-4 h-4 text-blue-700 shrink-0" />
                <span>{copy.downloadLabel}</span>
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'pdf', label: 'PDF', icon: FileText },
                    { id: 'docx', label: 'DOCX', icon: FileType2 },
                    { id: 'xlsx', label: 'XLSX', icon: FileSpreadsheet },
                    { id: 'csv', label: 'CSV', icon: Table2 },
                    { id: 'zip', label: 'ZIP', icon: FileArchive },
                  ] as const
                ).map((fmt) => {
                  const Icon = fmt.icon;
                  const isBusy = exportingFormat === fmt.id;
                  return (
                    <button
                      key={fmt.id}
                      type="button"
                      disabled={exportingFormat !== null}
                      onClick={() =>
                        void onDownloadPreviewData(fmt.id, {
                          columns: preview.columns,
                          rows: preview.rows,
                          summary: preview.summary,
                          rawRowCount: preview.stats.originalRows,
                          issuesFixedCount:
                            preview.stats.duplicatesRemoved +
                            preview.stats.cellsModified +
                            (preview.stats.columnsAdded || 0) +
                            preview.stats.columnsRemoved +
                            preview.stats.columnsRenamed,
                        })
                      }
                      className="min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-900 bg-white border border-blue-200 hover:bg-blue-100/70 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Icon className="w-3.5 h-3.5" />
                      )}
                      <span>{fmt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Bottom Sticky-Friendly Confirm / Cancel Row for Mobile */}
          <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={isApplying}
              onClick={handleCancelChanges}
              className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>{copy.cancelBtn}</span>
            </button>
            <button
              type="button"
              disabled={isApplying}
              onClick={() => void handleApplyChanges()}
              className="min-h-[44px] px-5 py-2 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {isApplying ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{copy.applyingBtn}</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>{copy.applyBtn}</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
