import { useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Cable,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Printer,
  RotateCcw,
  Trash2,
  Unplug,
  Usb,
} from 'lucide-react';
import type { CardRecord } from '../types/catalog';
import {
  type BarcodeType,
  type BorderStyle,
  type CodePosition,
  type ColorStyle,
  EXPORT_OPTIONS_META,
  type ExportOption,
  type FontScale,
  type LabelTemplateConfig,
  type LabelVisibleFields,
  PRINTER_BRAND_META,
  PRINTER_PRESETS,
  type PrinterBrand,
  buildDefaultTemplateFromPreset,
  clampDim,
  inchesToMm,
  mmToInches,
} from '../utils/labelTemplates';
import {
  type ConnectedPrinterInfo,
  type DirectProtocol,
  getPrinterBridgeCapabilities,
} from '../utils/printerBridge';
import LabelPreviewTile from './LabelPreviewTile';

interface LabelStudioPanelProps {
  config: LabelTemplateConfig;
  savedTemplates: LabelTemplateConfig[];
  sampleCards: CardRecord[];
  connectedPrinter: ConnectedPrinterInfo | null;
  connectingPrinter: boolean;
  printerError: string | null;
  printerSuccess: string | null;
  onChangeConfig: (next: LabelTemplateConfig) => void;
  onSaveTemplate: (name: string) => void;
  onLoadTemplate: (template: LabelTemplateConfig) => void;
  onDeleteTemplate: (id: string) => void;
  onConnectSerial: (protocol: DirectProtocol) => Promise<void>;
  onConnectUsb: (protocol: DirectProtocol) => Promise<void>;
  onConnectDymo: () => Promise<void>;
  onDisconnectPrinter: () => Promise<void>;
  onRunExport: (option: ExportOption, overrideCards?: CardRecord[]) => Promise<void>;
  exporting: boolean;
}

const FALLBACK_SAMPLE_CARD: CardRecord = {
  id: 'CPX-0142',
  name: 'Pikachu ex',
  set: 'Surging Sparks',
  set_code: 'SSP',
  number: '238/191',
  variant: 'Special Illustration Rare',
  condition: 'NM',
  status: 'in_stock',
  placement: 'display_case',
  market: 342.5,
  asking_price: 345,
  cost_basis: 260,
  label_status: 'pending',
};

const FIELD_TOGGLES: Array<{ key: keyof LabelVisibleFields; label: string }> = [
  { key: 'askingPrice', label: 'Asking Price' },
  { key: 'condition', label: 'Condition / Grade' },
  { key: 'cardName', label: 'Card Name' },
  { key: 'setInfo', label: 'Set / Set Code' },
  { key: 'cardNumber', label: 'Collector #' },
  { key: 'cardId', label: 'Inventory ID' },
  { key: 'marketPrice', label: 'Market Price' },
  { key: 'variant', label: 'Variant / Finish' },
  { key: 'placement', label: 'Placement' },
  { key: 'brandHeader', label: 'Shop Header' },
  { key: 'customFooter', label: 'Footer Note' },
];

export default function LabelStudioPanel({
  config,
  savedTemplates,
  sampleCards,
  connectedPrinter,
  connectingPrinter,
  printerError,
  printerSuccess,
  onChangeConfig,
  onSaveTemplate,
  onLoadTemplate,
  onDeleteTemplate,
  onConnectSerial,
  onConnectUsb,
  onConnectDymo,
  onDisconnectPrinter,
  onRunExport,
  exporting,
}: LabelStudioPanelProps) {
  const [brandFilter, setBrandFilter] = useState<'all' | PrinterBrand>('all');
  const [unit, setUnit] = useState<'in' | 'mm'>('in');
  const [previewZoom, setPreviewZoom] = useState<number>(1.8);
  const [sampleIndex, setSampleIndex] = useState<number>(0);
  const [templateNameInput, setTemplateNameInput] = useState<string>('');
  const [directProtocol, setDirectProtocol] = useState<DirectProtocol>(
    config.brand === 'rollo_munbyn' ? 'tspl' : 'zpl'
  );

  const capabilities = useMemo(() => getPrinterBridgeCapabilities(), []);

  const previewPool = sampleCards.length > 0 ? sampleCards : [FALLBACK_SAMPLE_CARD];
  const safeSampleIdx = sampleIndex % previewPool.length;
  const previewCard = previewPool[safeSampleIdx];

  const filteredPresets = useMemo(() => {
    if (brandFilter === 'all') return PRINTER_PRESETS;
    return PRINTER_PRESETS.filter((p) => p.brand === brandFilter);
  }, [brandFilter]);

  const updateField = (key: keyof LabelVisibleFields, value: boolean) => {
    onChangeConfig({
      ...config,
      fields: {
        ...config.fields,
        [key]: value,
      },
    });
  };

  const handleSelectPreset = (presetId: string) => {
    const preset = PRINTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const next = buildDefaultTemplateFromPreset(preset);
    // Preserve custom brand header & footer text if user already entered them
    onChangeConfig({
      ...next,
      brandHeaderText: config.brandHeaderText,
      customFooterText: config.customFooterText,
    });
    if (preset.brand === 'rollo_munbyn') setDirectProtocol('tspl');
    if (preset.brand === 'zebra') setDirectProtocol('zpl');
  };

  const handleWidthChange = (raw: string) => {
    const n = parseFloat(raw);
    if (!Number.isFinite(n)) return;
    const nextIn = unit === 'mm' ? mmToInches(n) : n;
    onChangeConfig({
      ...config,
      presetId: 'custom',
      brand: 'custom',
      widthIn: clampDim(nextIn, config.widthIn, 0.75, 8.5),
    });
  };

  const handleHeightChange = (raw: string) => {
    const n = parseFloat(raw);
    if (!Number.isFinite(n)) return;
    const nextIn = unit === 'mm' ? mmToInches(n) : n;
    onChangeConfig({
      ...config,
      presetId: 'custom',
      brand: 'custom',
      heightIn: clampDim(nextIn, config.heightIn, 0.4, 11),
    });
  };

  const handleSaveCurrentTemplate = () => {
    const trimmed = templateNameInput.trim();
    if (!trimmed) return;
    onSaveTemplate(trimmed);
    setTemplateNameInput('');
  };

  const widthDisplay = unit === 'mm' ? inchesToMm(config.widthIn) : config.widthIn;
  const heightDisplay = unit === 'mm' ? inchesToMm(config.heightIn) : config.heightIn;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left 7 Columns: Printer Presets, Content Designer & Direct Connection */}
      <div className="lg:col-span-7 pm-card border rounded-2xl divide-y divide-[var(--pm-border-subtle)] overflow-hidden">
        {/* Section 1: Printer & Label Stock */}
        <div className="p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
                1. Printer &amp; Label Stock
              </h2>
              <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
                Pick a common thermal roll or Avery sheet stock, or dial in custom dimensions.
              </p>
            </div>
            <div className="inline-flex p-0.5 rounded-lg bg-[var(--pm-surface-muted)]">
              {(['in', 'mm'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => setUnit(u)}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono font-semibold transition-colors ${
                    unit === u
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  {u}
                </button>
              ))}
            </div>
          </div>

          {/* Brand filter bar */}
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', 'All Printers'],
                ['avery_sheet', 'Avery / Sheet'],
                ['brother_ql', 'Brother QL'],
                ['dymo', 'DYMO'],
                ['zebra', 'Zebra'],
                ['rollo_munbyn', 'Rollo / Munbyn'],
                ['phomemo_niimbot', 'Phomemo / Mini'],
              ] as const
            ).map(([brandKey, label]) => (
              <button
                key={brandKey}
                type="button"
                onClick={() => setBrandFilter(brandKey)}
                className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  brandFilter === brandKey
                    ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                    : 'bg-[var(--pm-surface-muted)] text-[var(--pm-ink-secondary)] hover:text-[var(--pm-ink)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Preset selector grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[260px] overflow-y-auto pr-1">
            {filteredPresets.map((preset) => {
              const active = config.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`p-3 rounded-xl border text-left transition-colors ${
                    active
                      ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-soft)]'
                      : 'border-[var(--pm-border)] bg-[var(--pm-surface-hover)] hover:border-[var(--pm-ink-muted)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--pm-ink)] truncate">
                      {preset.shortLabel}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--pm-ink-muted)] shrink-0">
                      {preset.mediaType === 'roll' ? 'Roll' : 'Sheet'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--pm-ink-muted)] mt-1 truncate">
                    {preset.stockCode} · {preset.models}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Custom Size & Media Type Controls */}
          <div className="pt-3 border-t border-[var(--pm-border-subtle)] grid grid-cols-2 sm:grid-cols-4 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-[var(--pm-ink-muted)]">Media Format</span>
              <select
                value={config.mediaType}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    mediaType: e.target.value as 'roll' | 'sheet',
                  })
                }
                className="mt-1 w-full h-10 px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs font-semibold text-[var(--pm-ink)]"
              >
                <option value="roll">Thermal Roll (1-Up)</option>
                <option value="sheet">Adhesive Sheet Grid</option>
              </select>
            </label>

            <label className="block">
              <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                Width ({unit})
              </span>
              <input
                type="number"
                step={unit === 'mm' ? '0.5' : '0.05'}
                min={unit === 'mm' ? '19' : '0.75'}
                max={unit === 'mm' ? '215' : '8.5'}
                value={widthDisplay}
                onChange={(e) => handleWidthChange(e.target.value)}
                className="mt-1 w-full h-10 px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)] tabular-nums"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                Height ({unit})
              </span>
              <input
                type="number"
                step={unit === 'mm' ? '0.5' : '0.05'}
                min={unit === 'mm' ? '10' : '0.4'}
                max={unit === 'mm' ? '279' : '11'}
                value={heightDisplay}
                onChange={(e) => handleHeightChange(e.target.value)}
                className="mt-1 w-full h-10 px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)] tabular-nums"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                Copies / Card
              </span>
              <input
                type="number"
                min={1}
                max={10}
                value={config.copiesPerCard}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    copiesPerCard: Math.min(10, Math.max(1, parseInt(e.target.value, 10) || 1)),
                  })
                }
                className="mt-1 w-full h-10 px-2.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)] tabular-nums"
              />
            </label>
          </div>

          {/* Sheet Grid Calibration (when mediaType === 'sheet') */}
          {config.mediaType === 'sheet' && (
            <div className="pt-3 border-t border-[var(--pm-border-subtle)] space-y-3">
              <p className="text-xs font-semibold text-[var(--pm-ink)]">
                Sheet Page Alignment &amp; Partial-Sheet Reuse
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <label className="block">
                  <span className="text-[11px] text-[var(--pm-ink-muted)]">Paper</span>
                  <select
                    value={config.sheet.pageSize}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        sheet: { ...config.sheet, pageSize: e.target.value as 'letter' | 'a4' },
                      })
                    }
                    className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
                  >
                    <option value="letter">US Letter</option>
                    <option value="a4">A4</option>
                  </select>
                </label>

                <label className="block">
                  <span className="text-[11px] text-[var(--pm-ink-muted)]">Columns</span>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={config.sheet.cols}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        sheet: {
                          ...config.sheet,
                          cols: Math.min(8, Math.max(1, parseInt(e.target.value, 10) || 1)),
                        },
                      })
                    }
                    className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] text-[var(--pm-ink-muted)]">Rows</span>
                  <input
                    type="number"
                    min={1}
                    max={25}
                    value={config.sheet.rows}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        sheet: {
                          ...config.sheet,
                          rows: Math.min(25, Math.max(1, parseInt(e.target.value, 10) || 1)),
                        },
                      })
                    }
                    className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs text-[var(--pm-ink)]"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] text-[var(--pm-ink-muted)]">Skip Used Slots</span>
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, config.sheet.cols * config.sheet.rows - 1)}
                    value={config.sheet.startSlotOffset}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        sheet: {
                          ...config.sheet,
                          startSlotOffset: Math.max(0, parseInt(e.target.value, 10) || 0),
                        },
                      })
                    }
                    className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs text-[var(--pm-ink)]"
                  />
                </label>

                <label className="flex items-center gap-2 pt-5 cursor-pointer text-xs text-[var(--pm-ink)]">
                  <input
                    type="checkbox"
                    checked={config.sheet.showCutGuides}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        sheet: { ...config.sheet, showCutGuides: e.target.checked },
                      })
                    }
                    className="h-4 w-4 accent-[var(--pm-accent)]"
                  />
                  <span>Cut guides</span>
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Section 2: Label Content & Layout */}
        <div className="p-5 sm:p-6 space-y-4">
          <div>
            <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
              2. Label Fields &amp; Barcode Style
            </h2>
            <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
              Choose exactly which fields print on your sticker and how Sell Mode scans it.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {FIELD_TOGGLES.map((item) => (
              <label
                key={item.key}
                className="flex items-center gap-2 px-3 py-2 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] cursor-pointer text-xs font-medium text-[var(--pm-ink)]"
              >
                <input
                  type="checkbox"
                  checked={config.fields[item.key]}
                  onChange={(e) => updateField(item.key, e.target.checked)}
                  className="h-4 w-4 accent-[var(--pm-accent)] shrink-0"
                />
                <span className="truncate">{item.label}</span>
              </label>
            ))}
          </div>

          {(config.fields.brandHeader || config.fields.customFooter) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {config.fields.brandHeader && (
                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Shop / Brand Header Text
                  </span>
                  <input
                    type="text"
                    maxLength={28}
                    placeholder="e.g. CARDPAX"
                    value={config.brandHeaderText}
                    onChange={(e) =>
                      onChangeConfig({ ...config, brandHeaderText: e.target.value })
                    }
                    className="mt-1 w-full h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
                  />
                </label>
              )}
              {config.fields.customFooter && (
                <label className="block">
                  <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                    Custom Footer Note
                  </span>
                  <input
                    type="text"
                    maxLength={32}
                    placeholder="e.g. Ask about bundle pricing"
                    value={config.customFooterText}
                    onChange={(e) =>
                      onChangeConfig({ ...config, customFooterText: e.target.value })
                    }
                    className="mt-1 w-full h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
                  />
                </label>
              )}
            </div>
          )}

          {/* Barcode, Typography & Border selectors */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <label className="block">
              <span className="text-[11px] font-medium text-[var(--pm-ink-muted)]">
                Scannable Code
              </span>
              <select
                value={config.barcodeType}
                onChange={(e) =>
                  onChangeConfig({ ...config, barcodeType: e.target.value as BarcodeType })
                }
                className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
              >
                <option value="qr">QR Code (Sell Mode)</option>
                <option value="code128">Code 128 Barcode</option>
                <option value="none">No Barcode</option>
              </select>
            </label>

            <label className="block">
              <span className="text-[11px] font-medium text-[var(--pm-ink-muted)]">
                Code Position
              </span>
              <select
                disabled={config.barcodeType === 'none' || config.barcodeType === 'code128'}
                value={config.barcodeType === 'code128' ? 'bottom' : config.codePosition}
                onChange={(e) =>
                  onChangeConfig({ ...config, codePosition: e.target.value as CodePosition })
                }
                className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)] disabled:opacity-50"
              >
                <option value="right">Right Side</option>
                <option value="left">Left Side</option>
                <option value="bottom">Bottom</option>
              </select>
            </label>

            <label className="block">
              <span className="text-[11px] font-medium text-[var(--pm-ink-muted)]">
                Font Size
              </span>
              <select
                value={config.fontScale}
                onChange={(e) =>
                  onChangeConfig({ ...config, fontScale: e.target.value as FontScale })
                }
                className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
              >
                <option value="compact">Compact</option>
                <option value="standard">Standard</option>
                <option value="large">Large</option>
              </select>
            </label>

            <label className="block">
              <span className="text-[11px] font-medium text-[var(--pm-ink-muted)]">
                Ink Style
              </span>
              <select
                value={config.colorStyle}
                onChange={(e) =>
                  onChangeConfig({ ...config, colorStyle: e.target.value as ColorStyle })
                }
                className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
              >
                <option value="thermal_bw">Thermal Black &amp; White</option>
                <option value="brand_navy">CardPax Navy &amp; Accent</option>
              </select>
            </label>

            <label className="block">
              <span className="text-[11px] font-medium text-[var(--pm-ink-muted)]">
                Frame Border
              </span>
              <select
                value={config.borderStyle}
                onChange={(e) =>
                  onChangeConfig({ ...config, borderStyle: e.target.value as BorderStyle })
                }
                className="mt-1 w-full h-9 px-2 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
              >
                <option value="none">None</option>
                <option value="hairline">Hairline Box</option>
                <option value="rounded">Rounded Frame</option>
              </select>
            </label>
          </div>
        </div>

        {/* Section 3: Export Option & Direct Printer Connection */}
        <div className="p-5 sm:p-6 space-y-4">
          <div>
            <h2 className="font-display text-base font-bold text-[var(--pm-ink)]">
              3. Preferred Export &amp; Direct Printer Connection
            </h2>
            <p className="text-xs text-[var(--pm-ink-muted)] mt-0.5">
              Choose your default export format or connect directly to a thermal printer over USB, Serial, or DYMO Connect.
            </p>
          </div>

          {/* Export Format Choice Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {EXPORT_OPTIONS_META.map((opt) => {
              const active = config.defaultExport === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeConfig({ ...config, defaultExport: opt.id })}
                  className={`p-3 rounded-xl border text-left transition-colors ${
                    active
                      ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-soft)]'
                      : 'border-[var(--pm-border)] bg-[var(--pm-surface-hover)] hover:border-[var(--pm-ink-muted)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--pm-ink)]">{opt.label}</span>
                    <span className="font-mono text-[11px] text-[var(--pm-ink-muted)] shrink-0">
                      {opt.ext}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--pm-ink-muted)] mt-1 leading-snug">
                    {opt.bestFor}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Thermal DPI & Darkness Calibration */}
          <div className="grid grid-cols-2 gap-3 pt-2">
            <label className="block">
              <span className="text-xs font-medium text-[var(--pm-ink-muted)]">
                Thermal Resolution (ZPL / TSPL)
              </span>
              <select
                value={config.dpi}
                onChange={(e) =>
                  onChangeConfig({ ...config, dpi: Number(e.target.value) === 300 ? 300 : 203 })
                }
                className="mt-1 w-full h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] font-mono text-xs font-semibold text-[var(--pm-ink)]"
              >
                <option value={203}>203 DPI (Standard Zebra / Rollo / Munbyn)</option>
                <option value={300}>300 DPI (High-Res Zebra / Brother / DYMO)</option>
              </select>
            </label>

            <label className="block">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[var(--pm-ink-muted)]">Thermal Darkness</span>
                <span className="font-mono font-bold text-[var(--pm-ink)] tabular-nums">
                  {config.thermalDarkness} / 30
                </span>
              </div>
              <input
                type="range"
                min={5}
                max={30}
                value={config.thermalDarkness}
                onChange={(e) =>
                  onChangeConfig({ ...config, thermalDarkness: parseInt(e.target.value, 10) || 18 })
                }
                className="mt-3 w-full accent-[var(--pm-accent)]"
              />
            </label>
          </div>

          {/* Direct Hardware Connection Box */}
          <div className="pt-3 border-t border-[var(--pm-border-subtle)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-[var(--pm-ink)]">
                  Connect Label Printer Directly
                </p>
                <p className="text-[11px] text-[var(--pm-ink-muted)]">
                  {PRINTER_BRAND_META[config.brand].protocolHint}
                </p>
              </div>
              <div className="inline-flex p-0.5 rounded-lg bg-[var(--pm-surface-muted)]">
                {(
                  [
                    ['zpl', 'ZPL (Zebra)'],
                    ['tspl', 'TSPL (Rollo/Munbyn)'],
                  ] as const
                ).map(([proto, label]) => (
                  <button
                    key={proto}
                    type="button"
                    onClick={() => setDirectProtocol(proto)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      directProtocol === proto
                        ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                        : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {connectedPrinter ? (
              <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs">
                  <p className="font-bold text-emerald-900 dark:text-emerald-100">
                    Connected: {connectedPrinter.name}
                  </p>
                  <p className="text-emerald-800 dark:text-emerald-300 font-mono mt-0.5">
                    Protocol: {connectedPrinter.protocol.toUpperCase()} · Transport:{' '}
                    {connectedPrinter.transport}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => void onRunExport('direct_printer', [previewCard])}
                    className="min-h-[36px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold whitespace-nowrap disabled:opacity-50"
                  >
                    Print 1 Test Label
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDisconnectPrinter()}
                    className="min-h-[36px] px-3 rounded-lg border border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Unplug className="w-3.5 h-3.5" />
                    Disconnect
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={connectingPrinter}
                  onClick={() => void onConnectUsb(directProtocol)}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50 whitespace-nowrap"
                >
                  {connectingPrinter ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Usb className="w-3.5 h-3.5" />
                  )}
                  Connect USB Printer
                </button>
                <button
                  type="button"
                  disabled={connectingPrinter}
                  onClick={() => void onConnectSerial(directProtocol)}
                  className="min-h-[40px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50 whitespace-nowrap"
                >
                  <Cable className="w-3.5 h-3.5" />
                  Connect Serial Port
                </button>
                <button
                  type="button"
                  disabled={connectingPrinter}
                  onClick={() => void onConnectDymo()}
                  className="min-h-[40px] px-3.5 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] hover:bg-[var(--pm-surface-hover)] text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50 whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Detect DYMO Connect
                </button>
              </div>
            )}

            {!capabilities.webUsb && !capabilities.webSerial && (
              <p className="text-[11px] text-[var(--pm-ink-muted)]">
                Tip: Direct USB/Serial requires desktop Chrome or Edge. On Safari, Firefox, or mobile, use <strong>Vector PDF</strong> or <strong>System Print</strong> for exact-size output on any printer.
              </p>
            )}

            {printerError && (
              <p className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-xl px-3.5 py-2.5">
                {printerError}
              </p>
            )}
            {printerSuccess && (
              <p className="text-xs text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 rounded-xl px-3.5 py-2.5 flex items-center gap-2">
                <Check className="w-4 h-4 shrink-0" />
                {printerSuccess}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Right 5 Columns: Sticky Live WYSIWYG Preview, Saved Templates & Instant Exports */}
      <div className="lg:col-span-5 space-y-5 lg:sticky lg:top-6">
        <div className="pm-card border rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--pm-border-subtle)] flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-bold text-[var(--pm-ink)]">
                Live Label Preview
              </h3>
              <p className="font-mono text-[11px] text-[var(--pm-ink-muted)] tabular-nums mt-0.5">
                {config.widthIn}&quot; × {config.heightIn}&quot; · {inchesToMm(config.widthIn)} ×{' '}
                {inchesToMm(config.heightIn)} mm
              </p>
            </div>
            <div className="inline-flex p-0.5 rounded-lg bg-[var(--pm-surface-muted)]">
              {[1, 1.5, 1.8].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setPreviewZoom(z)}
                  className={`px-2 py-1 rounded-md text-[11px] font-mono font-semibold ${
                    previewZoom === z
                      ? 'bg-[var(--pm-primary)] text-[var(--pm-primary-fg)]'
                      : 'text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)]'
                  }`}
                >
                  {z}×
                </button>
              ))}
            </div>
          </div>

          {/* Ruler preview stage */}
          <div className="p-6 bg-[var(--pm-surface-muted)] flex flex-col items-center justify-center min-h-[210px] overflow-auto">
            <div className="shadow-md">
              <LabelPreviewTile card={previewCard} config={config} zoom={previewZoom} />
            </div>
            {previewPool.length > 1 && (
              <div className="mt-4 flex items-center gap-3 text-xs text-[var(--pm-ink-muted)]">
                <button
                  type="button"
                  onClick={() =>
                    setSampleIndex((i) => (i - 1 + previewPool.length) % previewPool.length)
                  }
                  className="w-7 h-7 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] flex items-center justify-center text-[var(--pm-ink)]"
                  aria-label="Previous sample card"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="font-mono tabular-nums">
                  {previewCard.id} ({safeSampleIdx + 1}/{previewPool.length})
                </span>
                <button
                  type="button"
                  onClick={() => setSampleIndex((i) => (i + 1) % previewPool.length)}
                  className="w-7 h-7 rounded-lg border border-[var(--pm-border)] bg-[var(--pm-surface)] flex items-center justify-center text-[var(--pm-ink)]"
                  aria-label="Next sample card"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Direct One-Click Export Actions */}
          <div className="p-4 sm:p-5 border-t border-[var(--pm-border-subtle)] space-y-2.5">
            <p className="text-xs font-semibold text-[var(--pm-ink-muted)]">
              Quick Export ({sampleCards.length > 0 ? `${sampleCards.length} queued cards` : 'Sample card'})
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={exporting}
                onClick={() =>
                  void onRunExport('pdf', sampleCards.length > 0 ? undefined : [previewCard])
                }
                className="min-h-[42px] px-3 rounded-xl bg-[var(--pm-accent)] hover:bg-[var(--pm-accent-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5" />
                Export PDF
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() =>
                  void onRunExport('browser_print', sampleCards.length > 0 ? undefined : [previewCard])
                }
                className="min-h-[42px] px-3 rounded-xl bg-[var(--pm-primary)] hover:bg-[var(--pm-primary-hover)] text-[var(--pm-primary-fg)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                System Print
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() =>
                  void onRunExport('zpl', sampleCards.length > 0 ? undefined : [previewCard])
                }
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] hover:border-[var(--pm-ink-muted)] text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Zebra .ZPL
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() =>
                  void onRunExport('tspl', sampleCards.length > 0 ? undefined : [previewCard])
                }
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] hover:border-[var(--pm-ink-muted)] text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Rollo .TSPL
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() =>
                  void onRunExport('png', sampleCards.length > 0 ? undefined : [previewCard])
                }
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] hover:border-[var(--pm-ink-muted)] text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                300 DPI PNG
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() =>
                  void onRunExport('csv', sampleCards.length > 0 ? undefined : [previewCard])
                }
                className="min-h-[38px] px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-hover)] hover:border-[var(--pm-ink-muted)] text-[var(--pm-ink)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Mail-Merge CSV
              </button>
            </div>
          </div>
        </div>

        {/* Saved Custom Templates */}
        <div className="pm-card border rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-bold text-[var(--pm-ink)]">
              Saved Label Templates
            </h3>
            <button
              type="button"
              onClick={() => onChangeConfig(buildDefaultTemplateFromPreset(PRINTER_PRESETS[0]))}
              className="text-xs font-semibold text-[var(--pm-ink-muted)] hover:text-[var(--pm-ink)] inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              placeholder="Template name (e.g. Show Mini Tag)"
              value={templateNameInput}
              onChange={(e) => setTemplateNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSaveCurrentTemplate();
              }}
              className="flex-1 h-10 px-3 rounded-xl border border-[var(--pm-border)] bg-[var(--pm-surface-muted)] text-xs text-[var(--pm-ink)]"
            />
            <button
              type="button"
              disabled={!templateNameInput.trim()}
              onClick={handleSaveCurrentTemplate}
              className="h-10 px-3.5 rounded-xl bg-[var(--pm-primary)] text-[var(--pm-primary-fg)] text-xs font-semibold disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              Save
            </button>
          </div>

          {savedTemplates.length === 0 ? (
            <p className="text-xs text-[var(--pm-ink-muted)]">
              Save your favorite printer + layout combinations here for 1-click switching between sleeves, slabs, and bulk boxes.
            </p>
          ) : (
            <div className="divide-y divide-[var(--pm-border-subtle)] border border-[var(--pm-border-subtle)] rounded-xl overflow-hidden">
              {savedTemplates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="px-3 py-2.5 bg-[var(--pm-surface-hover)] flex items-center justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() => onLoadTemplate(tpl)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="text-xs font-bold text-[var(--pm-ink)] truncate hover:text-[var(--pm-accent)]">
                      {tpl.name}
                    </p>
                    <p className="font-mono text-[11px] text-[var(--pm-ink-muted)] truncate">
                      {tpl.widthIn}&quot;×{tpl.heightIn}&quot; · {tpl.mediaType} ·{' '}
                      {tpl.defaultExport.toUpperCase()}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteTemplate(tpl.id)}
                    aria-label={`Delete ${tpl.name}`}
                    className="w-8 h-8 rounded-lg text-[var(--pm-ink-muted)] hover:text-red-600 flex items-center justify-center shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
