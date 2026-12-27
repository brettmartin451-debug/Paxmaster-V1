export type PrinterBrand =
  | 'brother_ql'
  | 'dymo'
  | 'zebra'
  | 'rollo_munbyn'
  | 'phomemo_niimbot'
  | 'avery_sheet'
  | 'custom';

export type LabelMediaType = 'roll' | 'sheet';

export type ExportOption =
  | 'pdf'
  | 'browser_print'
  | 'zpl'
  | 'tspl'
  | 'png'
  | 'csv'
  | 'direct_printer';

export type BarcodeType = 'qr' | 'code128' | 'none';
export type CodePosition = 'right' | 'left' | 'bottom';
export type FontScale = 'compact' | 'standard' | 'large';
export type BorderStyle = 'none' | 'hairline' | 'rounded';
export type ColorStyle = 'thermal_bw' | 'brand_navy';
export type PageSizeId = 'letter' | 'a4';

export interface LabelVisibleFields {
  brandHeader: boolean;
  askingPrice: boolean;
  marketPrice: boolean;
  condition: boolean;
  cardName: boolean;
  setInfo: boolean;
  cardNumber: boolean;
  variant: boolean;
  cardId: boolean;
  placement: boolean;
  customFooter: boolean;
}

export interface SheetLayoutConfig {
  pageSize: PageSizeId;
  cols: number;
  rows: number;
  marginTopIn: number;
  marginLeftIn: number;
  gapXIn: number;
  gapYIn: number;
  showCutGuides: boolean;
  startSlotOffset: number; // 0-based number of already-used labels to skip on first page
}

export interface LabelTemplateConfig {
  id: string;
  name: string;
  presetId: string;
  brand: PrinterBrand;
  mediaType: LabelMediaType;
  widthIn: number;
  heightIn: number;
  dpi: 203 | 300;
  thermalDarkness: number; // 5-30 for ZPL/TSPL
  defaultExport: ExportOption;
  barcodeType: BarcodeType;
  codePosition: CodePosition;
  fontScale: FontScale;
  borderStyle: BorderStyle;
  colorStyle: ColorStyle;
  brandHeaderText: string;
  customFooterText: string;
  copiesPerCard: number;
  fields: LabelVisibleFields;
  sheet: SheetLayoutConfig;
}

export interface PrinterPreset {
  id: string;
  name: string;
  shortLabel: string;
  brand: PrinterBrand;
  brandLabel: string;
  models: string;
  stockCode: string;
  mediaType: LabelMediaType;
  widthIn: number;
  heightIn: number;
  recommendedExport: ExportOption;
  defaultDpi: 203 | 300;
  defaultFontScale: FontScale;
  description: string;
  sheet?: Partial<SheetLayoutConfig>;
}

export const PRINTER_BRAND_META: Record<
  PrinterBrand,
  { label: string; protocolHint: string }
> = {
  avery_sheet: {
    label: 'Avery & Laser/Inkjet Sheets',
    protocolHint: 'Exact-size Vector PDF or Browser Print (US Letter / A4)',
  },
  brother_ql: {
    label: 'Brother QL Series',
    protocolHint: 'Exact-size Roll PDF, OS Print Driver, or P-touch CSV',
  },
  dymo: {
    label: 'DYMO LabelWriter',
    protocolHint: 'DYMO Connect Bridge, Exact-size Roll PDF, or CSV',
  },
  zebra: {
    label: 'Zebra Thermal (ZPL II)',
    protocolHint: 'Direct USB/Serial ZPL II, .zpl file, or Roll PDF',
  },
  rollo_munbyn: {
    label: 'Rollo / Munbyn / TSC (TSPL)',
    protocolHint: 'Direct USB/Serial TSPL2, .tspl file, or Roll PDF',
  },
  phomemo_niimbot: {
    label: 'Phomemo / Niimbot Mini',
    protocolHint: '300 DPI PNG, Exact-size Roll PDF, or OS Print',
  },
  custom: {
    label: 'Custom Size',
    protocolHint: 'Any custom roll or sheet dimensions in inches or mm',
  },
};

export const EXPORT_OPTIONS_META: Array<{
  id: ExportOption;
  label: string;
  shortLabel: string;
  ext: string;
  description: string;
  bestFor: string;
}> = [
  {
    id: 'pdf',
    label: 'Vector PDF (Exact Size)',
    shortLabel: 'PDF',
    ext: '.pdf',
    description: 'Exact physical label or Avery sheet dimensions with crisp vector text & scannable codes.',
    bestFor: 'All printers — Brother, DYMO, Rollo, Laser/Inkjet',
  },
  {
    id: 'browser_print',
    label: 'System Print Dialog',
    shortLabel: 'Print',
    ext: 'OS Print',
    description: 'Opens your OS print dialog with dynamic @page sizing matched to the selected label.',
    bestFor: 'Installed desktop drivers & AirPrint',
  },
  {
    id: 'direct_printer',
    label: 'Direct Printer Connection',
    shortLabel: 'Direct USB/Local',
    ext: 'USB / Serial / DYMO',
    description: 'Connect straight to Zebra (ZPL), Rollo/Munbyn (TSPL) via Web Serial/USB, or DYMO Connect.',
    bestFor: '1-click thermal counter printing',
  },
  {
    id: 'zpl',
    label: 'Zebra ZPL II File',
    shortLabel: 'ZPL II',
    ext: '.zpl',
    description: 'Native Zebra Programming Language commands with calibrated 203/300 DPI QR or Code 128.',
    bestFor: 'Zebra ZD410, ZD421, GK420d, LP2844',
  },
  {
    id: 'tspl',
    label: 'TSPL2 Thermal File',
    shortLabel: 'TSPL2',
    ext: '.tspl',
    description: 'Native TSPL2 commands for direct thermal shipping & barcode printers.',
    bestFor: 'Rollo, Munbyn, Nelko, Jadens, TSC',
  },
  {
    id: 'png',
    label: '300 DPI Image (PNG)',
    shortLabel: 'PNG 300 DPI',
    ext: '.png',
    description: 'High-resolution raster sheet or label strip ready for mobile thermal apps.',
    bestFor: 'Phomemo, Niimbot, Print Master apps',
  },
  {
    id: 'csv',
    label: 'Printer Mail-Merge CSV',
    shortLabel: 'CSV Merge',
    ext: '.csv',
    description: 'Clean columns for importing into Brother P-touch Editor, DYMO Connect, or Avery Design.',
    bestFor: 'Existing desktop label software templates',
  },
];

export const PRINTER_PRESETS: PrinterPreset[] = [
  {
    id: 'sheet_5col_compact',
    name: 'Compact Card Sleeve Sheet (5-Col)',
    shortLabel: '5-Col Sleeve Sheet',
    brand: 'avery_sheet',
    brandLabel: 'Sheet Printer',
    models: 'Any Laser / Inkjet (US Letter)',
    stockCode: '65-up · 1.55" × 0.72"',
    mediaType: 'sheet',
    widthIn: 1.55,
    heightIn: 0.72,
    recommendedExport: 'pdf',
    defaultDpi: 300,
    defaultFontScale: 'compact',
    description: 'CardPax standard high-density sleeve label sheet — 5 columns × 13 rows per US Letter page.',
    sheet: {
      pageSize: 'letter',
      cols: 5,
      rows: 13,
      marginTopIn: 0.45,
      marginLeftIn: 0.25,
      gapXIn: 0.06,
      gapYIn: 0.06,
      showCutGuides: true,
      startSlotOffset: 0,
    },
  },
  {
    id: 'avery_5160',
    name: 'Avery 5160 / 8160 (30-Up Address)',
    shortLabel: 'Avery 5160 (30-Up)',
    brand: 'avery_sheet',
    brandLabel: 'Avery Sheet',
    models: 'Avery 5160, 8160, 5260, 5960',
    stockCode: '30-up · 2.625" × 1.0"',
    mediaType: 'sheet',
    widthIn: 2.625,
    heightIn: 1.0,
    recommendedExport: 'pdf',
    defaultDpi: 300,
    defaultFontScale: 'standard',
    description: 'The most popular US Letter die-cut sticker sheet — great for slabs, toploaders, and team bags.',
    sheet: {
      pageSize: 'letter',
      cols: 3,
      rows: 10,
      marginTopIn: 0.5,
      marginLeftIn: 0.1875,
      gapXIn: 0.125,
      gapYIn: 0,
      showCutGuides: false,
      startSlotOffset: 0,
    },
  },
  {
    id: 'avery_5167',
    name: 'Avery 5167 / 8167 (80-Up Mini)',
    shortLabel: 'Avery 5167 (80-Up)',
    brand: 'avery_sheet',
    brandLabel: 'Avery Sheet',
    models: 'Avery 5167, 8167, 5267',
    stockCode: '80-up · 1.75" × 0.5"',
    mediaType: 'sheet',
    widthIn: 1.75,
    heightIn: 0.5,
    recommendedExport: 'pdf',
    defaultDpi: 300,
    defaultFontScale: 'compact',
    description: 'Ultra-compact peel-and-stick sleeve corner tags — 80 labels per US Letter sheet.',
    sheet: {
      pageSize: 'letter',
      cols: 4,
      rows: 20,
      marginTopIn: 0.5,
      marginLeftIn: 0.28,
      gapXIn: 0.31,
      gapYIn: 0,
      showCutGuides: false,
      startSlotOffset: 0,
    },
  },
  {
    id: 'avery_5163',
    name: 'Avery 5163 / 8163 (10-Up Box/Lot)',
    shortLabel: 'Avery 5163 (10-Up)',
    brand: 'avery_sheet',
    brandLabel: 'Avery Sheet',
    models: 'Avery 5163, 8163, 5263',
    stockCode: '10-up · 4.0" × 2.0"',
    mediaType: 'sheet',
    widthIn: 4.0,
    heightIn: 2.0,
    recommendedExport: 'pdf',
    defaultDpi: 300,
    defaultFontScale: 'large',
    description: 'Large showcase, slab box, or bulk lot labels — 10 per US Letter sheet.',
    sheet: {
      pageSize: 'letter',
      cols: 2,
      rows: 5,
      marginTopIn: 0.5,
      marginLeftIn: 0.156,
      gapXIn: 0.188,
      gapYIn: 0,
      showCutGuides: false,
      startSlotOffset: 0,
    },
  },
  {
    id: 'brother_dk1209',
    name: 'Brother QL DK-1209 (Small Address)',
    shortLabel: 'Brother DK-1209',
    brand: 'brother_ql',
    brandLabel: 'Brother QL',
    models: 'QL-800, QL-810W, QL-820NWB, QL-700',
    stockCode: 'DK-1209 · 2.4" × 1.1"',
    mediaType: 'roll',
    widthIn: 2.4,
    heightIn: 1.1,
    recommendedExport: 'pdf',
    defaultDpi: 300,
    defaultFontScale: 'standard',
    description: 'Ideal for display-case slabs, graded cards, and binder headers on Brother QL thermal printers.',
  },
  {
    id: 'brother_dk1204',
    name: 'Brother QL DK-1204 (Multi-Purpose)',
    shortLabel: 'Brother DK-1204',
    brand: 'brother_ql',
    brandLabel: 'Brother QL',
    models: 'QL-800, QL-810W, QL-820NWB, QL-700',
    stockCode: 'DK-1204 · 2.1" × 0.66"',
    mediaType: 'roll',
    widthIn: 2.1,
    heightIn: 0.66,
    recommendedExport: 'pdf',
    defaultDpi: 300,
    defaultFontScale: 'compact',
    description: 'Slim thermal die-cut sleeve & toploader strip for Brother QL series.',
  },
  {
    id: 'dymo_30336',
    name: 'DYMO 30336 (Multipurpose)',
    shortLabel: 'DYMO 30336',
    brand: 'dymo',
    brandLabel: 'DYMO LabelWriter',
    models: 'LabelWriter 450, 550, 4XL, 5XL',
    stockCode: '30336 · 2.125" × 1.0"',
    mediaType: 'roll',
    widthIn: 2.125,
    heightIn: 1.0,
    recommendedExport: 'pdf',
    defaultDpi: 300,
    defaultFontScale: 'standard',
    description: 'Dealer favorite DYMO multipurpose thermal label — fits toploaders and slab backs cleanly.',
  },
  {
    id: 'dymo_30332',
    name: 'DYMO 30332 (1" × 1" Square)',
    shortLabel: 'DYMO 30332 (1"×1")',
    brand: 'dymo',
    brandLabel: 'DYMO LabelWriter',
    models: 'LabelWriter 450, 550, 4XL, 5XL',
    stockCode: '30332 · 1.0" × 1.0"',
    mediaType: 'roll',
    widthIn: 1.0,
    heightIn: 1.0,
    recommendedExport: 'pdf',
    defaultDpi: 300,
    defaultFontScale: 'compact',
    description: 'Compact square corner price + QR tag for penny sleeves and binder pockets.',
  },
  {
    id: 'zebra_225x125',
    name: 'Zebra 2.25" × 1.25" Thermal Roll',
    shortLabel: 'Zebra 2.25"×1.25"',
    brand: 'zebra',
    brandLabel: 'Zebra ZPL',
    models: 'ZD410, ZD421, GK420d, GX430t, LP2844',
    stockCode: '2.25" × 1.25" Direct Thermal',
    mediaType: 'roll',
    widthIn: 2.25,
    heightIn: 1.25,
    recommendedExport: 'zpl',
    defaultDpi: 203,
    defaultFontScale: 'standard',
    description: 'Standard retail barcode roll for Zebra printers — supports native ZPL II and direct USB/Serial printing.',
  },
  {
    id: 'zebra_15x075',
    name: 'Zebra 1.5" × 0.75" Sleeve Tag',
    shortLabel: 'Zebra 1.5"×0.75"',
    brand: 'zebra',
    brandLabel: 'Zebra ZPL',
    models: 'ZD410, ZD421, GK420d, LP2844',
    stockCode: '1.5" × 0.75" Direct Thermal',
    mediaType: 'roll',
    widthIn: 1.5,
    heightIn: 0.75,
    recommendedExport: 'zpl',
    defaultDpi: 203,
    defaultFontScale: 'compact',
    description: 'Compact sleeve price sticker roll for Zebra 203/300 DPI printers.',
  },
  {
    id: 'rollo_2x1',
    name: 'Rollo / Munbyn 2" × 1" Thermal',
    shortLabel: 'Rollo / Munbyn 2"×1"',
    brand: 'rollo_munbyn',
    brandLabel: 'Rollo / Munbyn',
    models: 'Rollo X1038/X1040, Munbyn ITPP941, Nelko, TSC',
    stockCode: '2.0" × 1.0" Direct Thermal',
    mediaType: 'roll',
    widthIn: 2.0,
    heightIn: 1.0,
    recommendedExport: 'tspl',
    defaultDpi: 203,
    defaultFontScale: 'standard',
    description: 'Widely stocked 2" × 1" thermal sticker roll — outputs native TSPL2 or exact-size PDF.',
  },
  {
    id: 'phomemo_mini',
    name: 'Phomemo / Niimbot Mini (1.57" × 0.79")',
    shortLabel: 'Phomemo 40×20mm',
    brand: 'phomemo_niimbot',
    brandLabel: 'Phomemo / Niimbot',
    models: 'Phomemo M110 / M120 / M220, Niimbot B1 / B21',
    stockCode: '40mm × 20mm (1.57" × 0.79")',
    mediaType: 'roll',
    widthIn: 1.57,
    heightIn: 0.79,
    recommendedExport: 'png',
    defaultDpi: 300,
    defaultFontScale: 'compact',
    description: 'Portable Bluetooth thermal pocket roll — great for trade shows and card show tables.',
  },
  {
    id: 'thermal_mini_cardpax',
    name: 'Mini Sleeve Sticker (1.25" × 0.62")',
    shortLabel: 'Mini 1.25"×0.62"',
    brand: 'phomemo_niimbot',
    brandLabel: 'Mini Thermal',
    models: 'Any 1.25" thermal roll printer',
    stockCode: '1.25" × 0.62" Mini Tag',
    mediaType: 'roll',
    widthIn: 1.25,
    heightIn: 0.62,
    recommendedExport: 'pdf',
    defaultDpi: 203,
    defaultFontScale: 'compact',
    description: 'Ultra-tiny sleeve corner sticker that leaves card art completely unobstructed.',
  },
];

const ACTIVE_CONFIG_KEY = 'paxmaster_label_config_v2';
const SAVED_TEMPLATES_KEY = 'paxmaster_saved_label_templates_v2';

export function buildDefaultTemplateFromPreset(preset: PrinterPreset): LabelTemplateConfig {
  const isTiny = preset.widthIn <= 1.35 || preset.heightIn <= 0.65;
  const isLarge = preset.widthIn >= 2.5 && preset.heightIn >= 1.2;

  return {
    id: `active-${preset.id}`,
    name: preset.name,
    presetId: preset.id,
    brand: preset.brand,
    mediaType: preset.mediaType,
    widthIn: preset.widthIn,
    heightIn: preset.heightIn,
    dpi: preset.defaultDpi,
    thermalDarkness: 18,
    defaultExport: preset.recommendedExport,
    barcodeType: 'qr',
    codePosition: preset.widthIn <= 1.1 && preset.heightIn >= 0.9 ? 'bottom' : 'right',
    fontScale: preset.defaultFontScale,
    borderStyle: preset.mediaType === 'sheet' ? 'hairline' : 'none',
    colorStyle: preset.mediaType === 'sheet' ? 'brand_navy' : 'thermal_bw',
    brandHeaderText: '',
    customFooterText: '',
    copiesPerCard: 1,
    fields: {
      brandHeader: isLarge,
      askingPrice: true,
      marketPrice: isLarge,
      condition: true,
      cardName: true,
      setInfo: !isTiny || preset.widthIn >= 1.2,
      cardNumber: !isTiny || preset.widthIn >= 1.2,
      variant: isLarge,
      cardId: true,
      placement: false,
      customFooter: false,
    },
    sheet: {
      pageSize: preset.sheet?.pageSize ?? 'letter',
      cols: preset.sheet?.cols ?? 5,
      rows: preset.sheet?.rows ?? 13,
      marginTopIn: preset.sheet?.marginTopIn ?? 0.45,
      marginLeftIn: preset.sheet?.marginLeftIn ?? 0.25,
      gapXIn: preset.sheet?.gapXIn ?? 0.06,
      gapYIn: preset.sheet?.gapYIn ?? 0.06,
      showCutGuides: preset.sheet?.showCutGuides ?? true,
      startSlotOffset: 0,
    },
  };
}

export function getPresetById(id: string): PrinterPreset {
  return PRINTER_PRESETS.find((p) => p.id === id) || PRINTER_PRESETS[0];
}

export function loadActiveLabelConfig(): LabelTemplateConfig {
  const fallback = buildDefaultTemplateFromPreset(PRINTER_PRESETS[0]);
  try {
    const raw = localStorage.getItem(ACTIVE_CONFIG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LabelTemplateConfig>;
    return {
      ...fallback,
      ...parsed,
      widthIn: clampDim(parsed.widthIn, fallback.widthIn, 0.75, 8.5),
      heightIn: clampDim(parsed.heightIn, fallback.heightIn, 0.4, 11),
      copiesPerCard: Math.min(10, Math.max(1, Math.round(parsed.copiesPerCard ?? 1))),
      thermalDarkness: Math.min(30, Math.max(5, Math.round(parsed.thermalDarkness ?? 18))),
      fields: {
        ...fallback.fields,
        ...(parsed.fields || {}),
      },
      sheet: {
        ...fallback.sheet,
        ...(parsed.sheet || {}),
      },
    };
  } catch {
    return fallback;
  }
}

export function saveActiveLabelConfig(config: LabelTemplateConfig): void {
  try {
    localStorage.setItem(ACTIVE_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSavedLabelTemplates(): LabelTemplateConfig[] {
  try {
    const raw = localStorage.getItem(SAVED_TEMPLATES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LabelTemplateConfig[]) : [];
  } catch {
    return [];
  }
}

export function saveSavedLabelTemplates(templates: LabelTemplateConfig[]): void {
  try {
    localStorage.setItem(SAVED_TEMPLATES_KEY, JSON.stringify(templates));
  } catch {
    // Ignore storage quota errors
  }
}

export function clampDim(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, Number(val.toFixed(3))));
}

export function inchesToMm(inches: number): number {
  return Number((inches * 25.4).toFixed(1));
}

export function mmToInches(mm: number): number {
  return Number((mm / 25.4).toFixed(3));
}
