import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  Printer,
  SlidersHorizontal,
  Square,
  Usb,
} from 'lucide-react';
import type { CardPaxCatalog, CardRecord } from '../types/catalog';
import {
  formatCurrency,
  formatPlacement,
  getNextBatchName,
  isLocatedCard,
} from '../utils/catalogUtils';
import { formatUserFriendlyError } from '../utils/userErrors';
import { OFFLINE_READ_ONLY_ACTION_MESSAGE } from '../utils/offlineSyncPolicy';
import {
  EXPORT_OPTIONS_META,
  type ExportOption,
  type LabelTemplateConfig,
  PRINTER_PRESETS,
  buildDefaultTemplateFromPreset,
  inchesToMm,
  loadActiveLabelConfig,
  loadSavedLabelTemplates,
  saveActiveLabelConfig,
  saveSavedLabelTemplates,
} from '../utils/labelTemplates';
import {
  downloadTsplFile,
  downloadZplFile,
  expandCardsByCopies,
  exportLabelsToCsv,
  exportLabelsToPdf,
  exportLabelsToPng,
} from '../utils/labelExporters';
import {
  type ConnectedPrinterInfo,
  type DirectProtocol,
  connectSerialThermalPrinter,
  connectUsbThermalPrinter,
  disconnectDirectPrinter,
  probeDymoLocalService,
  sendLabelsToConnectedPrinter,
} from '../utils/printerBridge';
import LabelPreviewTile from './LabelPreviewTile';
import LabelStudioPanel from './LabelStudioPanel';

interface LabelBatchViewProps {
  catalog: CardPaxCatalog;
  priceUpdateCardIds?: Set<string>;
  readOnlyOffline?: boolean;
  onUpdateLabelBatch: (
    cardIds: string[],
    labelStatus: 'pending' | 'batched' | 'printed',
    batchName: string | null
  ) => void;
  onSelectCard: (cardId: string) => void;
  onGoToIntake: () => void;
}

type LabelTab = 'pending' | 'batched' | 'printed';
type WorkspaceTab = 'queue' | 'studio';

export default function LabelBatchView({
  catalog,
  priceUpdateCardIds,
  readOnlyOffline = false,
  onUpdateLabelBatch,
  onSelectCard,
  onGoToIntake,
}: LabelBatchViewProps) {
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('queue');
  const [activeTab, setActiveTab] = useState<LabelTab>('pending');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchNameInput, setBatchNameInput] = useState<string>('');
  const [showPrintPreview, setShowPrintPreview] = useState(true);
  const [activeBatchFilter, setActiveBatchFilter] = useState<string>('all');

  // Custom Label Template & Saved Presets state
  const [labelConfig, setLabelConfig] = useState<LabelTemplateConfig>(() =>
    loadActiveLabelConfig()
  );
  const [savedTemplates, setSavedTemplates] = useState<LabelTemplateConfig[]>(() =>
    loadSavedLabelTemplates()
  );

  // Direct printer connection & export feedback state
  const [connectedPrinter, setConnectedPrinter] = useState<ConnectedPrinterInfo | null>(null);
  const [connectingPrinter, setConnectingPrinter] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusSuccess, setStatusSuccess] = useState<string | null>(null);

  const handleChangeConfig = useCallback((next: LabelTemplateConfig) => {
    setLabelConfig(next);
    saveActiveLabelConfig(next);
  }, []);

  const handleSaveTemplate = useCallback(
    (name: string) => {
      const nextTemplate: LabelTemplateConfig = {
        ...labelConfig,
        id: `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
      };
      const updated = [nextTemplate, ...savedTemplates];
      setSavedTemplates(updated);
      saveSavedLabelTemplates(updated);
      setLabelConfig(nextTemplate);
      saveActiveLabelConfig(nextTemplate);
      setStatusError(null);
      setStatusSuccess(`Saved label template "${name}".`);
    },
    [labelConfig, savedTemplates]
  );

  const handleLoadTemplate = useCallback((template: LabelTemplateConfig) => {
    setLabelConfig(template);
    saveActiveLabelConfig(template);
    setStatusError(null);
    setStatusSuccess(`Loaded template "${template.name}".`);
  }, []);

  const handleDeleteTemplate = useCallback(
    (id: string) => {
      const updated = savedTemplates.filter((t) => t.id !== id);
      setSavedTemplates(updated);
      saveSavedLabelTemplates(updated);
    },
    [savedTemplates]
  );

  // Keep dynamic @page print CSS synchronized with the active custom label dimensions
  useEffect(() => {
    const styleId = 'paxmaster-dynamic-label-page-style';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }

    if (labelConfig.mediaType === 'roll') {
      styleEl.textContent = `@media print { @page { size: ${labelConfig.widthIn}in ${labelConfig.heightIn}in; margin: 0; } body { margin: 0; } }`;
    } else {
      const pageSizeCss = labelConfig.sheet.pageSize === 'a4' ? 'A4 portrait' : 'letter portrait';
      styleEl.textContent = `@media print { @page { size: ${pageSizeCss}; margin: ${labelConfig.sheet.marginTopIn}in ${labelConfig.sheet.marginLeftIn}in; } }`;
    }

    return () => {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
    };
  }, [labelConfig]);

  const locatedCards = useMemo(
    () => catalog.cards.filter(isLocatedCard),
    [catalog.cards]
  );

  const pendingCards = useMemo(
    () => locatedCards.filter((c) => c.label_status === 'pending'),
    [locatedCards]
  );

  const batchedCards = useMemo(
    () => locatedCards.filter((c) => c.label_status === 'batched'),
    [locatedCards]
  );

  const printedCards = useMemo(
    () => locatedCards.filter((c) => c.label_status === 'printed'),
    [locatedCards]
  );

  const suggestedBatchName = useMemo(() => getNextBatchName(catalog), [catalog]);
  const targetBatchName = batchNameInput.trim() || suggestedBatchName;

  const currentList = useMemo(() => {
    const base =
      activeTab === 'pending'
        ? pendingCards
        : activeTab === 'batched'
        ? batchedCards
        : printedCards;

    if (activeTab === 'pending' || activeBatchFilter === 'all') return base;
    return base.filter((c) => (c.label_batch || 'Unassigned') === activeBatchFilter);
  }, [activeTab, pendingCards, batchedCards, printedCards, activeBatchFilter]);

  const batchNamesForTab = useMemo(() => {
    const source = activeTab === 'batched' ? batchedCards : printedCards;
    const set = new Set<string>();
    for (const c of source) {
      set.add(c.label_batch || 'Unassigned');
    }
    return Array.from(set).sort();
  }, [activeTab, batchedCards, printedCards]);

  const visibleSelectedCards = useMemo(
    () => currentList.filter((c) => selectedIds.has(c.id)),
    [currentList, selectedIds]
  );

  const printableCards: CardRecord[] =
    visibleSelectedCards.length > 0 ? visibleSelectedCards : currentList;

  const expandedPrintableCards = useMemo(
    () => expandCardsByCopies(printableCards, labelConfig.copiesPerCard),
    [printableCards, labelConfig.copiesPerCard]
  );

  const allVisibleSelected =
    currentList.length > 0 && currentList.every((c) => selectedIds.has(c.id));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(currentList.map((c) => c.id)));
    }
  };

  const toggleCard = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleAssignBatch = (targetStatus: 'batched' | 'printed') => {
    const ids =
      visibleSelectedCards.length > 0
        ? visibleSelectedCards.map((c) => c.id)
        : currentList.map((c) => c.id);
    if (ids.length === 0) return;

    const batchToUse =
      activeTab === 'batched' && activeBatchFilter !== 'all'
        ? activeBatchFilter
        : targetBatchName;

    onUpdateLabelBatch(ids, targetStatus, batchToUse);
    setSelectedIds(new Set());
    setBatchNameInput('');
  };

  // Direct hardware connections
  const handleConnectSerial = useCallback(async (protocol: DirectProtocol) => {
    setStatusError(null);
    setStatusSuccess(null);
    setConnectingPrinter(true);
    try {
      const info = await connectSerialThermalPrinter(protocol);
      setConnectedPrinter(info);
      setStatusSuccess(`Connected to ${info.name}. Ready to print directly.`);
    } catch (err) {
      setStatusError(formatUserFriendlyError(err, { action: 'Connecting to serial printer' }));
    } finally {
      setConnectingPrinter(false);
    }
  }, []);

  const handleConnectUsb = useCallback(async (protocol: DirectProtocol) => {
    setStatusError(null);
    setStatusSuccess(null);
    setConnectingPrinter(true);
    try {
      const info = await connectUsbThermalPrinter(protocol);
      setConnectedPrinter(info);
      setStatusSuccess(`Connected to ${info.name}. Ready to print directly.`);
    } catch (err) {
      setStatusError(formatUserFriendlyError(err, { action: 'Connecting to USB printer' }));
    } finally {
      setConnectingPrinter(false);
    }
  }, []);

  const handleConnectDymo = useCallback(async () => {
    setStatusError(null);
    setStatusSuccess(null);
    setConnectingPrinter(true);
    try {
      const info = await probeDymoLocalService();
      setConnectedPrinter(info);
      setStatusSuccess(`Detected local DYMO Connect printer: ${info.name}.`);
    } catch (err) {
      setStatusError(formatUserFriendlyError(err, { action: 'Detecting DYMO Connect printer' }));
    } finally {
      setConnectingPrinter(false);
    }
  }, []);

  const handleDisconnectPrinter = useCallback(async () => {
    await disconnectDirectPrinter();
    setConnectedPrinter(null);
    setStatusSuccess('Printer disconnected.');
  }, []);

  // Unified export dispatcher supporting PDF, System Print, ZPL, TSPL, PNG, CSV & Direct Hardware Print
  const handleRunExport = useCallback(
    async (option: ExportOption, overrideCards?: CardRecord[]) => {
      const targetCards = overrideCards ?? printableCards;
      if (targetCards.length === 0) return;

      setStatusError(null);
      setStatusSuccess(null);
      setExporting(true);

      const batchTitle =
        activeTab === 'batched' && activeBatchFilter !== 'all'
          ? activeBatchFilter
          : targetBatchName || 'cardpax-labels';
      const totalLabelCount = targetCards.length * Math.max(1, labelConfig.copiesPerCard);

      try {
        switch (option) {
          case 'pdf':
            exportLabelsToPdf(targetCards, labelConfig, batchTitle);
            setStatusSuccess(
              `Downloaded exact-size Vector PDF (${totalLabelCount} ${
                totalLabelCount === 1 ? 'label' : 'labels'
              } · ${labelConfig.widthIn}"×${labelConfig.heightIn}").`
            );
            break;

          case 'browser_print':
            setShowPrintPreview(true);
            setTimeout(() => {
              window.print();
            }, 140);
            break;

          case 'zpl':
            downloadZplFile(targetCards, labelConfig, batchTitle);
            setStatusSuccess(
              `Downloaded Zebra ZPL II print file (${totalLabelCount} labels at ${labelConfig.dpi} DPI).`
            );
            break;

          case 'tspl':
            downloadTsplFile(targetCards, labelConfig, batchTitle);
            setStatusSuccess(
              `Downloaded Rollo/Munbyn TSPL2 print file (${totalLabelCount} labels at ${labelConfig.dpi} DPI).`
            );
            break;

          case 'png':
            await exportLabelsToPng(targetCards, labelConfig, batchTitle);
            setStatusSuccess(`Downloaded 300 DPI PNG label image (${totalLabelCount} labels).`);
            break;

          case 'csv':
            exportLabelsToCsv(targetCards, labelConfig, batchTitle);
            setStatusSuccess(
              `Downloaded Mail-Merge CSV (${totalLabelCount} rows) for Brother P-touch, DYMO Connect, or Avery.`
            );
            break;

          case 'direct_printer': {
            if (!connectedPrinter) {
              setWorkspaceTab('studio');
              setStatusError(
                'Connect your USB, Serial, or DYMO printer below first, or switch the export dropdown to Vector PDF / System Print.'
              );
              break;
            }
            const sentCount = await sendLabelsToConnectedPrinter(
              connectedPrinter,
              targetCards,
              labelConfig
            );
            setStatusSuccess(`Sent ${sentCount} labels directly to ${connectedPrinter.name}.`);
            break;
          }
        }
      } catch (err) {
        setStatusError(formatUserFriendlyError(err, { action: 'Exporting labels' }));
      } finally {
        setExporting(false);
      }
    },
    [
      activeBatchFilter,
      activeTab,
      connectedPrinter,
      labelConfig,
      printableCards,
      targetBatchName,
    ]
  );

  // Quick preset selector value (matches either saved template ID or built-in preset ID)
  const quickPresetValue = useMemo(() => {
    if (savedTemplates.some((t) => t.id === labelConfig.id)) {
      return `saved:${labelConfig.id}`;
    }
    if (PRINTER_PRESETS.some((p) => p.id === labelConfig.presetId)) {
      return `preset:${labelConfig.presetId}`;
    }
    return 'custom';
  }, [labelConfig.id, labelConfig.presetId, savedTemplates]);

  const handleQuickPresetSelect = (rawVal: string) => {
    if (rawVal.startsWith('saved:')) {
      const id = rawVal.slice(6);
      const found = savedTemplates.find((t) => t.id === id);
      if (found) handleLoadTemplate(found);
      return;
    }
    if (rawVal.startsWith('preset:')) {
      const id = rawVal.slice(7);
      const found = PRINTER_PRESETS.find((p) => p.id === id);
      if (found) {
        const next = buildDefaultTemplateFromPreset(found);
        handleChangeConfig({
          ...next,
          brandHeaderText: labelConfig.brandHeaderText,
          customFooterText: labelConfig.customFooterText,
        });
      }
    }
  };

  const activeExportMeta =
    EXPORT_OPTIONS_META.find((o) => o.id === labelConfig.defaultExport) || EXPORT_OPTIONS_META[0];

  const exportButtonIcon =
    labelConfig.defaultExport === 'pdf' ? (
      <FileText className="w-4 h-4" />
    ) : labelConfig.defaultExport === 'png' ? (
      <ImageIcon className="w-4 h-4" />
    ) : labelConfig.defaultExport === 'csv' ? (
      <FileSpreadsheet className="w-4 h-4" />
    ) : labelConfig.defaultExport === 'direct_printer' ? (
      <Usb className="w-4 h-4" />
    ) : labelConfig.defaultExport === 'zpl' || labelConfig.defaultExport === 'tspl' ? (
      <Download className="w-4 h-4" />
    ) : (
      <Printer className="w-4 h-4" />
    );

  return (
    <div className="space-y-6">
      {/* Screen-Only Management UI */}
      <div className="print:hidden space-y-6">
        {/* Header + Workspace Mode Switch */}
        <section className="pm-card border rounded-2xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-2xl font-bold text-[var(--pm-ink)]">
                Labels &amp; Printers
              </h1>
              <div
                role="tablist"
                aria-label="Label workspace mode"
                className="inline-flex p-1 bg-[var(--pm-surface-muted)] rounded-xl"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={workspaceTab === 'queue'}
                  onClick={() => setWorkspaceTab('queue')}
                  className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    workspaceTab === 'queue'
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  Batch Queue
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={workspaceTab === 'studio'}
                  onClick={() => setWorkspaceTab('studio')}
                  className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                    workspaceTab === 'studio'
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Label Designer &amp; Printers
                </button>
              </div>
            </div>
            <p className="mt-1.5 text-sm text-[var(--pm-ink-muted)]">
              {workspaceTab === 'studio'
                ? 'Design custom sleeve, toploader, or slab labels, save templates, pick PDF / ZPL / TSPL / PNG / CSV export, or connect a thermal printer.'
                : 'Group pending cards into batches, pick your label printer stock and export format, and print scannable Sell Mode labels.'}
            </p>
          </div>

          {workspaceTab === 'queue' && (
            <div
              role="tablist"
              aria-label="Label status queue"
              className="flex items-center gap-1 p-1 bg-[var(--pm-surface-muted)] rounded-xl self-start"
            >
              {(
                [
                  ['pending', 'Pending', pendingCards.length],
                  ['batched', 'Batched', batchedCards.length],
                  ['printed', 'Printed', printedCards.length],
                ] as const
              ).map(([tab, label, count]) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab}
                  onClick={() => {
                    setActiveTab(tab);
                    setSelectedIds(new Set());
                    setActiveBatchFilter('all');
                  }}
                  className={`min-h-[40px] px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    activeTab === tab
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  {label}
                  <span
                    className={`ml-1.5 font-mono tabular-nums ${
                      activeTab === tab ? 'opacity-80' : 'text-[var(--pm-ink-subtle)]'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Studio Mode */}
        {workspaceTab === 'studio' ? (
          <LabelStudioPanel
            config={labelConfig}
            savedTemplates={savedTemplates}
            sampleCards={printableCards.length > 0 ? printableCards : locatedCards.slice(0, 20)}
            connectedPrinter={connectedPrinter}
            connectingPrinter={connectingPrinter}
            printerError={statusError}
            printerSuccess={statusSuccess}
            onChangeConfig={handleChangeConfig}
            onSaveTemplate={handleSaveTemplate}
            onLoadTemplate={handleLoadTemplate}
            onDeleteTemplate={handleDeleteTemplate}
            onConnectSerial={handleConnectSerial}
            onConnectUsb={handleConnectUsb}
            onConnectDymo={handleConnectDymo}
            onDisconnectPrinter={handleDisconnectPrinter}
            onRunExport={handleRunExport}
            exporting={exporting}
          />
        ) : (
          <>
            {/* Status feedback banner */}
            {statusError && (
              <div
                role="alert"
                className="rounded-2xl px-4 py-3 border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 text-sm text-red-800 dark:text-red-200 flex items-center justify-between gap-3"
              >
                <span>{statusError}</span>
                <button
                  type="button"
                  onClick={() => setStatusError(null)}
                  className="text-xs font-semibold underline shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}

            {statusSuccess && (
              <div
                role="status"
                className="rounded-2xl px-4 py-3 border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 text-sm text-emerald-900 dark:text-emerald-100 flex items-center justify-between gap-3"
              >
                <span className="flex items-center gap-2">
                  <Check className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  {statusSuccess}
                </span>
                <button
                  type="button"
                  onClick={() => setStatusSuccess(null)}
                  className="text-xs font-semibold underline shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Price-Update Pending Labels Notice */}
            {activeTab === 'pending' &&
              priceUpdateCardIds &&
              pendingCards.some((c) => priceUpdateCardIds.has(c.id)) && (
                <div
                  role="status"
                  className="rounded-2xl px-4 sm:px-5 py-3.5 border border-[var(--pm-accent)]/40 flex flex-wrap items-center justify-between gap-3 text-sm"
                  style={{ backgroundColor: 'var(--pm-accent-soft)' }}
                >
                  <p className="text-[var(--pm-ink)]">
                    <strong className="font-mono text-[var(--pm-accent)] tabular-nums">
                      {pendingCards.filter((c) => priceUpdateCardIds.has(c.id)).length}
                    </strong>{' '}
                    pending{' '}
                    {pendingCards.filter((c) => priceUpdateCardIds.has(c.id)).length === 1
                      ? 'label is'
                      : 'labels are'}{' '}
                    queued from recent <strong>price updates</strong> on Workbench.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const ids = pendingCards
                        .filter((c) => priceUpdateCardIds.has(c.id))
                        .map((c) => c.id);
                      setSelectedIds(new Set(ids));
                    }}
                    className="min-h-[36px] px-3 rounded-xl bg-[var(--pm-surface)] border border-[var(--pm-accent)]/40 hover:bg-[var(--pm-accent)] hover:text-white text-[var(--pm-accent)] text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    Select Price-Update Labels
                  </button>
                </div>
              )}

            {/* Batch & Custom Printer Export Toolbar */}
            <section className="pm-card border rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3 items-end">
                {/* Batch ID or Filter */}
                {activeTab === 'pending' ? (
                  <label className="block xl:col-span-3">
                    <span className="text-xs font-semibold text-[var(--pm-ink-muted)]">
                      Batch ID (suggested: {suggestedBatchName})
                    </span>
                    <input
                      type="text"
                      value={batchNameInput}
                      onChange={(e) => setBatchNameInput(e.target.value)}
                      placeholder={suggestedBatchName}
                      className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm font-semibold text-[var(--pm-ink)]"
                    />
                  </label>
                ) : batchNamesForTab.length > 0 ? (
                  <label className="block xl:col-span-3">
                    <span className="text-xs font-semibold text-[var(--pm-ink-muted)]">
                      Filter by Batch
                    </span>
                    <select
                      value={activeBatchFilter}
                      onChange={(e) => {
                        setActiveBatchFilter(e.target.value);
                        setSelectedIds(new Set());
                      }}
                      className="mt-1 w-full h-11 px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-sm text-[var(--pm-ink)]"
                    >
                      <option value="all">All Batches ({batchNamesForTab.length})</option>
                      {batchNamesForTab.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {/* Printer Stock / Custom Template Selector */}
                <label className="block xl:col-span-4">
                  <span className="text-xs font-semibold text-[var(--pm-ink-muted)]">
                    Printer Stock / Template
                  </span>
                  <select
                    value={quickPresetValue}
                    onChange={(e) => handleQuickPresetSelect(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs sm:text-sm font-medium text-[var(--pm-ink)]"
                  >
                    {savedTemplates.length > 0 && (
                      <optgroup label="Saved Custom Templates">
                        {savedTemplates.map((tpl) => (
                          <option key={tpl.id} value={`saved:${tpl.id}`}>
                            ★ {tpl.name} ({tpl.widthIn}&quot;×{tpl.heightIn}&quot;)
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="Avery & Sheet Printers">
                      {PRINTER_PRESETS.filter((p) => p.brand === 'avery_sheet').map((p) => (
                        <option key={p.id} value={`preset:${p.id}`}>
                          {p.name} ({p.widthIn}&quot;×{p.heightIn}&quot;)
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Brother QL Thermal">
                      {PRINTER_PRESETS.filter((p) => p.brand === 'brother_ql').map((p) => (
                        <option key={p.id} value={`preset:${p.id}`}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="DYMO LabelWriter">
                      {PRINTER_PRESETS.filter((p) => p.brand === 'dymo').map((p) => (
                        <option key={p.id} value={`preset:${p.id}`}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Zebra / Rollo / Munbyn / Phomemo">
                      {PRINTER_PRESETS.filter(
                        (p) =>
                          p.brand === 'zebra' ||
                          p.brand === 'rollo_munbyn' ||
                          p.brand === 'phomemo_niimbot'
                      ).map((p) => (
                        <option key={p.id} value={`preset:${p.id}`}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                    {quickPresetValue === 'custom' && (
                      <option value="custom">
                        Custom ({labelConfig.widthIn}&quot; × {labelConfig.heightIn}&quot;)
                      </option>
                    )}
                  </select>
                </label>

                {/* Export Option Selector */}
                <label className="block xl:col-span-3">
                  <span className="text-xs font-semibold text-[var(--pm-ink-muted)]">
                    Export / Output Option
                  </span>
                  <select
                    value={labelConfig.defaultExport}
                    onChange={(e) =>
                      handleChangeConfig({
                        ...labelConfig,
                        defaultExport: e.target.value as ExportOption,
                      })
                    }
                    className="mt-1 w-full h-11 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs sm:text-sm font-medium text-[var(--pm-ink)]"
                  >
                    {EXPORT_OPTIONS_META.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label} ({opt.ext})
                      </option>
                    ))}
                  </select>
                </label>

                {/* Primary Export CTA */}
                <div className="xl:col-span-2 flex gap-2">
                  <button
                    type="button"
                    disabled={printableCards.length === 0 || exporting}
                    onClick={() => void handleRunExport(labelConfig.defaultExport)}
                    className="flex-1 min-h-[44px] px-4 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-40 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
                  >
                    {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : exportButtonIcon}
                    {activeExportMeta.shortLabel} ({expandedPrintableCards.length})
                  </button>
                </div>
              </div>

              {/* Secondary Batch & Quick-Format Action Row */}
              <div className="pt-3 border-t border-[var(--pm-border-subtle)] flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {currentList.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      className="min-h-[38px] px-2.5 -ml-2 rounded-lg hover:bg-[var(--pm-surface-hover)] flex items-center gap-2 font-semibold text-[var(--pm-ink)]"
                    >
                      {allVisibleSelected ? (
                        <CheckSquare className="w-4 h-4 text-[var(--pm-accent)]" />
                      ) : (
                        <Square className="w-4 h-4 text-[var(--pm-ink-subtle)]" />
                      )}
                      {allVisibleSelected
                        ? `Deselect All (${currentList.length})`
                        : `Select All (${currentList.length})`}
                    </button>
                  )}

                  <span className="text-[var(--pm-ink-muted)] hidden sm:inline">·</span>
                  <span className="font-mono text-[var(--pm-ink-muted)] tabular-nums">
                    {labelConfig.widthIn}&quot;×{labelConfig.heightIn}&quot; (
                    {inchesToMm(labelConfig.widthIn)}×{inchesToMm(labelConfig.heightIn)}mm)
                  </span>
                  {connectedPrinter && (
                    <>
                      <span className="text-[var(--pm-ink-muted)]">·</span>
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        Printer ready: {connectedPrinter.name}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeTab === 'pending' && currentList.length > 0 && (
                    <button
                      type="button"
                      disabled={readOnlyOffline}
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      onClick={() => handleAssignBatch('batched')}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      Group into {targetBatchName} (
                      {visibleSelectedCards.length || currentList.length})
                    </button>
                  )}

                  {(activeTab === 'pending' || activeTab === 'batched') && currentList.length > 0 && (
                    <button
                      type="button"
                      disabled={readOnlyOffline}
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      onClick={() => handleAssignBatch('printed')}
                      className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Mark Printed ({visibleSelectedCards.length || currentList.length})
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('studio')}
                    className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] text-xs font-semibold text-[var(--pm-ink)] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    Customize Label
                  </button>

                  {currentList.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowPrintPreview((v) => !v)}
                      className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] text-xs font-semibold text-[var(--pm-ink)] whitespace-nowrap"
                    >
                      {showPrintPreview ? 'Hide Preview' : 'Show Preview'}
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Card Queue List */}
            {currentList.length === 0 ? (
              <div className="pm-card border rounded-2xl p-10 text-center">
                <p className="font-display text-lg font-bold text-[var(--pm-ink)]">
                  {activeTab === 'pending'
                    ? 'All labels are caught up'
                    : activeTab === 'batched'
                    ? 'No batched labels waiting to print'
                    : 'No printed labels found'}
                </p>
                <p className="mt-1.5 text-sm text-[var(--pm-ink-muted)] max-w-md mx-auto">
                  {activeTab === 'pending'
                    ? 'Every located card currently has a printed or batched label. New cards added via Intake automatically land here as pending.'
                    : 'Select pending cards and group them into a batch to stage labels for your printer.'}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  {activeTab === 'pending' && (
                    <button
                      type="button"
                      disabled={readOnlyOffline}
                      title={readOnlyOffline ? OFFLINE_READ_ONLY_ACTION_MESSAGE : undefined}
                      onClick={onGoToIntake}
                      className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold"
                    >
                      Add Card via Intake
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('studio')}
                    className="min-h-[44px] px-5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-sm font-semibold"
                  >
                    Open Label Designer
                  </button>
                </div>
              </div>
            ) : (
              <div className="pm-card border rounded-2xl divide-y divide-[var(--pm-border-subtle)] overflow-hidden">
                {currentList.map((card) => {
                  const checked = selectedIds.has(card.id);
                  return (
                    <div
                      key={card.id}
                      className={`px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 transition-colors ${
                        checked
                          ? 'bg-[var(--pm-surface-muted)]'
                          : 'hover:bg-[var(--pm-surface-hover)]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => toggleCard(card.id)}
                          aria-label={`Select ${card.id}`}
                          className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-xl text-[var(--pm-ink)]"
                        >
                          {checked ? (
                            <CheckSquare className="w-5 h-5 text-[var(--pm-accent)]" />
                          ) : (
                            <Square className="w-5 h-5 text-[var(--pm-ink-subtle)]" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectCard(card.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="font-mono text-xs font-bold text-[var(--pm-ink)]">
                              {card.id}
                            </span>
                            <span className="font-semibold text-sm text-[var(--pm-ink)] hover:text-[var(--pm-accent)]">
                              {card.name}
                            </span>
                          </div>
                          <div className="mt-0.5 text-xs text-[var(--pm-ink-muted)] flex flex-wrap items-center gap-x-1.5">
                            <span>{card.set}</span>
                            {card.number && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono">#{card.number}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="font-mono font-semibold text-[var(--pm-ink)]">
                              {card.condition}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatPlacement(card.placement)}</span>
                            {card.label_batch && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono font-medium text-[var(--pm-ink)]">
                                  {card.label_batch}
                                </span>
                              </>
                            )}
                            {priceUpdateCardIds?.has(card.id) && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-[var(--pm-accent)]">
                                  Price Update
                                </span>
                              </>
                            )}
                          </div>
                        </button>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="font-mono text-base font-bold text-[var(--pm-ink)] tabular-nums">
                          {formatCurrency(card.asking_price)}
                        </div>
                        <div className="font-mono text-[11px] text-[var(--pm-ink-subtle)] tabular-nums">
                          Mkt {formatCurrency(card.market)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Printable Label Sheet / Roll — Visible in Queue Preview Mode & Always in @media print */}
      {expandedPrintableCards.length > 0 && (
        <section
          className={`${
            workspaceTab === 'queue' && showPrintPreview ? 'block' : 'hidden print:block'
          } pm-card border print:border-0 print:bg-white rounded-2xl print:rounded-none p-5 print:p-0`}
        >
          <div className="print:hidden flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-[var(--pm-border-subtle)]">
            <div>
              <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                Label Output Preview ({expandedPrintableCards.length}{' '}
                {expandedPrintableCards.length === 1 ? 'label' : 'labels'})
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                {labelConfig.name} · {labelConfig.widthIn}&quot; × {labelConfig.heightIn}&quot; (
                {labelConfig.mediaType === 'roll'
                  ? '1 label per roll break'
                  : `${labelConfig.sheet.cols}×${labelConfig.sheet.rows} ${labelConfig.sheet.pageSize.toUpperCase()} sheet`}
                )
              </p>
            </div>

            {/* One-click quick export strip right above the preview */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleRunExport('pdf')}
                className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5" />
                Export PDF
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleRunExport('browser_print')}
                className="min-h-[38px] px-3.5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Now
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleRunExport('zpl')}
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold whitespace-nowrap"
              >
                .ZPL
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleRunExport('tspl')}
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold whitespace-nowrap"
              >
                .TSPL
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleRunExport('png')}
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold whitespace-nowrap"
              >
                .PNG
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleRunExport('csv')}
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-[var(--pm-ink)] text-xs font-semibold whitespace-nowrap"
              >
                .CSV
              </button>
            </div>
          </div>

          <div
            style={
              labelConfig.mediaType === 'sheet'
                ? {
                    gridTemplateColumns: `repeat(${labelConfig.sheet.cols}, ${labelConfig.widthIn}in)`,
                    columnGap: `${labelConfig.sheet.gapXIn}in`,
                    rowGap: `${labelConfig.sheet.gapYIn}in`,
                  }
                : undefined
            }
            className={
              labelConfig.mediaType === 'sheet'
                ? 'flex flex-wrap items-start gap-2 print:grid'
                : 'flex flex-wrap print:flex-col items-start gap-2 print:gap-0'
            }
          >
            {/* Optional blank leading slots for partially-used Avery sheets */}
            {labelConfig.mediaType === 'sheet' &&
              labelConfig.sheet.startSlotOffset > 0 &&
              Array.from({ length: labelConfig.sheet.startSlotOffset }, (_, idx) => (
                <div
                  key={`skip-${idx}`}
                  style={{
                    width: `${labelConfig.widthIn}in`,
                    height: `${labelConfig.heightIn}in`,
                  }}
                  className="border border-dashed border-[var(--pm-border)] print:border-transparent rounded bg-[var(--pm-surface-muted)]/40 print:bg-transparent flex items-center justify-center text-[10px] font-mono text-[var(--pm-ink-subtle)] print:text-transparent"
                >
                  Skipped #{idx + 1}
                </div>
              ))}

            {expandedPrintableCards.map((card, idx) => (
              <LabelPreviewTile
                key={`lbl-${card.id}-${idx}`}
                card={card}
                config={labelConfig}
                isPrintTile
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
