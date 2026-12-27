import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { CardRecord } from '../types/catalog';
import { formatCurrency, formatPlacement } from './catalogUtils';
import type { LabelTemplateConfig } from './labelTemplates';

/**
 * Standard Code 128B symbol patterns (values 0..106) for scannable 1D linear barcodes.
 * Each entry encodes alternating bar/space widths summing to 11 modules (13 for STOP).
 */
const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

export interface Code128Bars {
  bars: Array<{ x: number; w: number }>;
  totalModules: number;
}

/**
 * Encodes an ASCII string (e.g. "CPX-0042") into Code 128B bar coordinates.
 */
export function encodeCode128B(rawValue: string): Code128Bars {
  const sanitized = (rawValue.trim() || 'CARDPAX').replace(/[^\x20-\x7E]/g, '');
  const codes: number[] = [104]; // START B
  let checksum = 104;

  for (let i = 0; i < sanitized.length; i += 1) {
    const val = Math.max(0, Math.min(94, sanitized.charCodeAt(i) - 32));
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // STOP

  const quiet = 6;
  let x = quiet;
  const bars: Array<{ x: number; w: number }> = [];

  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code] || CODE128_PATTERNS[0];
    for (let j = 0; j < pattern.length; j += 1) {
      const width = Number(pattern[j]);
      if (j % 2 === 0) {
        bars.push({ x, w: width });
      }
      x += width;
    }
  }

  return { bars, totalModules: x + quiet };
}

export function expandCardsByCopies(cards: CardRecord[], copiesPerCard: number): CardRecord[] {
  const copies = Math.min(10, Math.max(1, Math.round(copiesPerCard || 1)));
  if (copies === 1) return cards;
  const out: CardRecord[] = [];
  for (const c of cards) {
    for (let i = 0; i < copies; i += 1) {
      out.push(c);
    }
  }
  return out;
}

export interface LabelTextLines {
  brandHeader: string;
  priceText: string;
  marketText: string;
  conditionText: string;
  nameText: string;
  setLine: string;
  variantText: string;
  idText: string;
  placementText: string;
  footerText: string;
}

export function buildLabelTextLines(
  card: CardRecord,
  config: LabelTemplateConfig
): LabelTextLines {
  const setLabel = card.set_code || card.set || '';
  const numPart = config.fields.cardNumber && card.number ? `#${card.number}` : '';
  const setLine =
    config.fields.setInfo && setLabel
      ? numPart
        ? `${setLabel} ${numPart}`
        : setLabel
      : numPart;

  return {
    brandHeader: config.fields.brandHeader ? config.brandHeaderText.trim() || 'CARDPAX' : '',
    priceText: config.fields.askingPrice ? formatCurrency(card.asking_price) : '',
    marketText: config.fields.marketPrice ? `Mkt ${formatCurrency(card.market)}` : '',
    conditionText: config.fields.condition ? card.condition || '' : '',
    nameText: config.fields.cardName ? card.name || '' : '',
    setLine,
    variantText: config.fields.variant && card.variant ? card.variant : '',
    idText: config.fields.cardId ? card.id : '',
    placementText: config.fields.placement ? formatPlacement(card.placement) : '',
    footerText: config.fields.customFooter ? config.customFooterText.trim() : '',
  };
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function safeFileSlug(name: string): string {
  return (name || 'labels')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/**
 * Truncates text cleanly to fit a given width in jsPDF (in inches).
 */
function truncatePdfText(doc: jsPDF, text: string, maxWidthIn: number): string {
  if (!text) return '';
  if (doc.getTextWidth(text) <= maxWidthIn) return text;
  let trimmed = text;
  while (trimmed.length > 2 && doc.getTextWidth(`${trimmed}…`) > maxWidthIn) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

/**
 * Draws a single crisp vector label at (xIn, yIn) with exact physical dimensions (wIn, hIn) in jsPDF.
 */
function drawPdfLabel(
  doc: jsPDF,
  card: CardRecord,
  config: LabelTemplateConfig,
  xIn: number,
  yIn: number
): void {
  const w = config.widthIn;
  const h = config.heightIn;
  const pad = Math.min(0.06, Math.max(0.03, Math.min(w, h) * 0.06));
  const lines = buildLabelTextLines(card, config);

  const isBrandColor = config.colorStyle === 'brand_navy';
  const primaryRgb: [number, number, number] = isBrandColor ? [20, 33, 61] : [0, 0, 0];
  const mutedRgb: [number, number, number] = isBrandColor ? [81, 96, 122] : [45, 45, 45];
  const accentRgb: [number, number, number] = isBrandColor ? [224, 79, 38] : [0, 0, 0];

  // Background fill (pure white)
  doc.setFillColor(255, 255, 255);
  doc.rect(xIn, yIn, w, h, 'F');

  // Optional border or sheet cut guide
  if (config.borderStyle === 'hairline' || config.borderStyle === 'rounded') {
    doc.setDrawColor(isBrandColor ? 180 : 120, isBrandColor ? 188 : 120, isBrandColor ? 200 : 120);
    doc.setLineWidth(0.008);
    if (config.borderStyle === 'rounded') {
      doc.roundedRect(xIn + 0.01, yIn + 0.01, w - 0.02, h - 0.02, 0.04, 0.04, 'S');
    } else {
      doc.rect(xIn + 0.005, yIn + 0.005, w - 0.01, h - 0.01, 'S');
    }
  } else if (config.mediaType === 'sheet' && config.sheet.showCutGuides) {
    doc.setDrawColor(215, 215, 215);
    doc.setLineWidth(0.005);
    doc.rect(xIn, yIn, w, h, 'S');
  }

  // Reserve space for QR / Code 128 barcode
  const hasCode = config.barcodeType !== 'none';
  const codePos = config.codePosition;
  let textX = xIn + pad;
  let textY = yIn + pad;
  let textW = w - pad * 2;
  let textH = h - pad * 2;

  let codeBox: { x: number; y: number; w: number; h: number } | null = null;
  if (hasCode) {
    if (codePos === 'bottom' || config.barcodeType === 'code128') {
      const barH = Math.min(h * 0.34, Math.max(0.18, h * 0.28));
      codeBox = {
        x: xIn + pad,
        y: yIn + h - pad - barH,
        w: w - pad * 2,
        h: barH,
      };
      textH = h - pad * 2 - barH - 0.025;
    } else {
      const side = Math.min(h - pad * 2, w * 0.38);
      if (codePos === 'left') {
        codeBox = { x: xIn + pad, y: yIn + (h - side) / 2, w: side, h: side };
        textX = xIn + pad + side + 0.04;
        textW = w - pad * 2 - side - 0.04;
      } else {
        codeBox = { x: xIn + w - pad - side, y: yIn + (h - side) / 2, w: side, h: side };
        textW = w - pad * 2 - side - 0.04;
      }
    }
  }

  // Draw scannable code (crisp vector rectangles — never blurry!)
  if (codeBox && hasCode) {
    if (config.barcodeType === 'qr') {
      const qr = QRCode.create(card.id || 'CARDPAX', { errorCorrectionLevel: 'M' });
      const count = qr.modules.size;
      const side = Math.min(codeBox.w, codeBox.h);
      const qx = codeBox.x + (codeBox.w - side) / 2;
      const qy = codeBox.y + (codeBox.h - side) / 2;
      const modSize = side / (count + 2);
      doc.setFillColor(...primaryRgb);
      for (let r = 0; r < count; r += 1) {
        for (let c = 0; c < count; c += 1) {
          if (qr.modules.get(r, c)) {
            doc.rect(qx + (c + 1) * modSize, qy + (r + 1) * modSize, modSize + 0.001, modSize + 0.001, 'F');
          }
        }
      }
    } else if (config.barcodeType === 'code128') {
      const encoded = encodeCode128B(card.id);
      const modW = codeBox.w / encoded.totalModules;
      doc.setFillColor(...primaryRgb);
      for (const bar of encoded.bars) {
        doc.rect(codeBox.x + bar.x * modW, codeBox.y, bar.w * modW, codeBox.h, 'F');
      }
    }
  }

  // Font scaling based on physical height + user FontScale
  const scaleFactor =
    config.fontScale === 'large' ? 1.16 : config.fontScale === 'compact' ? 0.86 : 1.0;
  const baseScale = Math.min(1.5, Math.max(0.68, h / 0.78)) * scaleFactor;

  const ptToIn = (pt: number) => pt / 72;
  let cursorY = textY;
  const maxY = textY + textH;

  // 1. Optional brand header
  if (lines.brandHeader && cursorY + ptToIn(6 * baseScale) < maxY) {
    const fs = Math.max(5.5, 6 * baseScale);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(fs);
    doc.setTextColor(...accentRgb);
    cursorY += ptToIn(fs) * 0.85;
    doc.text(truncatePdfText(doc, lines.brandHeader.toUpperCase(), textW), textX, cursorY);
    cursorY += 0.025;
  }

  // 2. Price + Condition headline row
  if (lines.priceText || lines.conditionText) {
    const priceFs = Math.max(7.5, 11.5 * baseScale);
    const condFs = Math.max(6, 7.5 * baseScale);
    cursorY += ptToIn(priceFs) * 0.85;
    let rowX = textX;

    if (lines.priceText) {
      doc.setFont('courier', 'bold');
      doc.setFontSize(priceFs);
      doc.setTextColor(...primaryRgb);
      const pTxt = truncatePdfText(doc, lines.priceText, textW * 0.65);
      doc.text(pTxt, rowX, cursorY);
      rowX += doc.getTextWidth(pTxt) + 0.04;
    }

    if (lines.conditionText && rowX < textX + textW - 0.12) {
      doc.setFont('courier', 'bold');
      doc.setFontSize(condFs);
      doc.setTextColor(...mutedRgb);
      doc.text(truncatePdfText(doc, lines.conditionText, textX + textW - rowX), rowX, cursorY);
    }

    if (lines.marketText && textW > 1.35) {
      doc.setFont('courier', 'normal');
      doc.setFontSize(Math.max(5.5, 6.2 * baseScale));
      doc.setTextColor(...mutedRgb);
      const mW = doc.getTextWidth(lines.marketText);
      if (rowX + mW + 0.15 < textX + textW) {
        doc.text(lines.marketText, textX + textW - mW, cursorY);
      }
    }
    cursorY += 0.03;
  }

  // 3. Card Name
  if (lines.nameText && cursorY + ptToIn(6.5 * baseScale) <= maxY + 0.02) {
    const nameFs = Math.max(6.5, 8.2 * baseScale);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(nameFs);
    doc.setTextColor(...primaryRgb);
    cursorY += ptToIn(nameFs) * 0.85;
    doc.text(truncatePdfText(doc, lines.nameText, textW), textX, cursorY);
    cursorY += 0.025;
  }

  // 4. Set & Card Number + optional Variant
  const setAndVariant = [lines.setLine, lines.variantText].filter(Boolean).join(' · ');
  if (setAndVariant && cursorY + ptToIn(5.5 * baseScale) <= maxY + 0.02) {
    const setFs = Math.max(5.5, 6.6 * baseScale);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(setFs);
    doc.setTextColor(...mutedRgb);
    cursorY += ptToIn(setFs) * 0.85;
    doc.text(truncatePdfText(doc, setAndVariant, textW), textX, cursorY);
    cursorY += 0.022;
  }

  // 5. ID + Placement + Footer line
  const bottomMeta = [lines.idText, lines.placementText, lines.footerText].filter(Boolean).join(' · ');
  if (bottomMeta && cursorY + ptToIn(5.5 * baseScale) <= maxY + 0.04) {
    const idFs = Math.max(5.8, 7 * baseScale);
    doc.setFont('courier', 'bold');
    doc.setFontSize(idFs);
    doc.setTextColor(...primaryRgb);
    cursorY += ptToIn(idFs) * 0.85;
    doc.text(truncatePdfText(doc, bottomMeta, textW), textX, Math.min(cursorY, maxY));
  }
}

/**
 * Generates and downloads an exact-size Vector PDF for either:
 * - Thermal Roll printers (1 label per page at exact widthIn x heightIn), or
 * - Sheet printers (Avery 5160 / 5167 / 5163 / 5-Col / Custom Sheet on US Letter or A4).
 */
export function exportLabelsToPdf(
  cards: CardRecord[],
  config: LabelTemplateConfig,
  batchTitle = 'cardpax-labels'
): void {
  const expanded = expandCardsByCopies(cards, config.copiesPerCard);
  if (expanded.length === 0) return;

  if (config.mediaType === 'roll') {
    const orientation = config.widthIn >= config.heightIn ? 'landscape' : 'portrait';
    const doc = new jsPDF({
      orientation,
      unit: 'in',
      format: [config.widthIn, config.heightIn],
      compress: true,
    });

    expanded.forEach((card, idx) => {
      if (idx > 0) {
        doc.addPage([config.widthIn, config.heightIn], orientation);
      }
      drawPdfLabel(doc, card, config, 0, 0);
    });

    doc.save(`${safeFileSlug(batchTitle)}-${config.widthIn}x${config.heightIn}in.pdf`);
    return;
  }

  // Sheet layout (US Letter = 8.5x11in, A4 = 8.27x11.69in)
  const pageDims: [number, number] =
    config.sheet.pageSize === 'a4' ? [8.27, 11.69] : [8.5, 11];
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'in',
    format: pageDims,
    compress: true,
  });

  const cols = Math.max(1, config.sheet.cols);
  const rows = Math.max(1, config.sheet.rows);
  const perPage = cols * rows;
  const startOffset = Math.max(0, Math.min(perPage - 1, Math.floor(config.sheet.startSlotOffset || 0)));

  expanded.forEach((card, idx) => {
    const absoluteSlot = idx + startOffset;
    const pageIndex = Math.floor(absoluteSlot / perPage);
    const slotInPage = absoluteSlot % perPage;

    if (idx > 0 && slotInPage === 0) {
      doc.addPage(pageDims, 'portrait');
    }
    // Ensure we have enough pages if startOffset pushed slot onto a new page
    while (doc.getNumberOfPages() <= pageIndex) {
      doc.addPage(pageDims, 'portrait');
    }

    const row = Math.floor(slotInPage / cols);
    const col = slotInPage % cols;
    const x = config.sheet.marginLeftIn + col * (config.widthIn + config.sheet.gapXIn);
    const y = config.sheet.marginTopIn + row * (config.heightIn + config.sheet.gapYIn);
    drawPdfLabel(doc, card, config, x, y);
  });

  doc.save(`${safeFileSlug(batchTitle)}-sheet.pdf`);
}

function escapeZplText(str: string): string {
  return str.replace(/[\^~\\]/g, ' ').replace(/[^\x20-\x7E]/g, '').trim();
}

/**
 * Generates native Zebra ZPL II print stream calibrated to 203 or 300 DPI.
 */
export function generateZplForCards(cards: CardRecord[], config: LabelTemplateConfig): string {
  const expanded = expandCardsByCopies(cards, config.copiesPerCard);
  const dpi = config.dpi || 203;
  const pw = Math.round(config.widthIn * dpi);
  const ll = Math.round(config.heightIn * dpi);
  const pad = Math.round(0.05 * dpi);
  const scaleMult = config.fontScale === 'large' ? 1.15 : config.fontScale === 'compact' ? 0.85 : 1;
  const darkness = Math.min(30, Math.max(5, config.thermalDarkness || 18));

  const blocks: string[] = [];

  for (const card of expanded) {
    const lines = buildLabelTextLines(card, config);
    const cmds: string[] = ['^XA', `^PW${pw}`, `^LL${ll}`, `^MD${darkness}`, '^CI28'];

    const hasQr = config.barcodeType === 'qr';
    const has128 = config.barcodeType === 'code128';
    const qrMag = Math.max(2, Math.min(6, Math.round((Math.min(pw, ll) / 140) * (dpi / 203) * 2)));
    const qrReserved = hasQr ? Math.min(Math.round(pw * 0.36), Math.round(ll - pad * 2)) : 0;

    let textLeft = pad;
    let textWidth = pw - pad * 2;

    if (hasQr) {
      if (config.codePosition === 'left') {
        cmds.push(`^FO${pad},${pad}^BQN,2,${qrMag}^FDMA,${escapeZplText(card.id)}^FS`);
        textLeft = pad + qrReserved + Math.round(0.04 * dpi);
        textWidth = pw - textLeft - pad;
      } else {
        const qrX = Math.max(pad, pw - pad - qrReserved);
        cmds.push(`^FO${qrX},${pad}^BQN,2,${qrMag}^FDMA,${escapeZplText(card.id)}^FS`);
        textWidth = Math.max(60, qrX - pad - Math.round(0.03 * dpi));
      }
    }

    let y = pad;
    const priceH = Math.round(24 * (dpi / 203) * scaleMult);
    const nameH = Math.round(18 * (dpi / 203) * scaleMult);
    const smallH = Math.round(15 * (dpi / 203) * scaleMult);

    if (lines.brandHeader) {
      cmds.push(
        `^FO${textLeft},${y}^A0N,${smallH},${Math.round(smallH * 0.85)}^FB${textWidth},1,0,L^FD${escapeZplText(
          lines.brandHeader.toUpperCase()
        )}^FS`
      );
      y += smallH + 4;
    }

    const headline = [lines.priceText, lines.conditionText].filter(Boolean).join('  ');
    if (headline) {
      cmds.push(
        `^FO${textLeft},${y}^A0N,${priceH},${Math.round(priceH * 0.9)}^FB${textWidth},1,0,L^FD${escapeZplText(
          headline
        )}^FS`
      );
      y += priceH + 5;
    }

    if (lines.nameText) {
      cmds.push(
        `^FO${textLeft},${y}^A0N,${nameH},${Math.round(nameH * 0.85)}^FB${textWidth},1,0,L^FD${escapeZplText(
          lines.nameText
        )}^FS`
      );
      y += nameH + 4;
    }

    const meta = [lines.setLine, lines.variantText].filter(Boolean).join(' - ');
    if (meta && y + smallH < ll - pad) {
      cmds.push(
        `^FO${textLeft},${y}^A0N,${smallH},${Math.round(smallH * 0.8)}^FB${textWidth},1,0,L^FD${escapeZplText(
          meta
        )}^FS`
      );
      y += smallH + 4;
    }

    const idFooter = [lines.idText, lines.footerText].filter(Boolean).join(' ');
    if (idFooter && y + smallH < ll - (has128 ? Math.round(0.28 * dpi) : pad)) {
      cmds.push(
        `^FO${textLeft},${y}^A0N,${smallH},${Math.round(smallH * 0.85)}^FB${textWidth},1,0,L^FD${escapeZplText(
          idFooter
        )}^FS`
      );
    }

    if (has128) {
      const bcH = Math.max(24, Math.round(0.22 * dpi));
      const bcY = Math.max(pad, ll - pad - bcH);
      cmds.push(`^FO${pad},${bcY}^BY1,2,${bcH}^BCN,${bcH},N,N,N^FD${escapeZplText(card.id)}^FS`);
    }

    cmds.push('^PQ1', '^XZ');
    blocks.push(cmds.join('\n'));
  }

  return blocks.join('\n\n') + '\n';
}

export function downloadZplFile(
  cards: CardRecord[],
  config: LabelTemplateConfig,
  batchTitle = 'cardpax-labels'
): void {
  const zpl = generateZplForCards(cards, config);
  triggerBlobDownload(new Blob([zpl], { type: 'text/plain;charset=utf-8' }), `${safeFileSlug(batchTitle)}.zpl`);
}

function escapeTsplText(str: string): string {
  return str.replace(/"/g, "'").replace(/[^\x20-\x7E]/g, '').trim();
}

/**
 * Generates native TSPL2 commands for Rollo, Munbyn, Nelko, Jadens, and TSC thermal printers.
 */
export function generateTsplForCards(cards: CardRecord[], config: LabelTemplateConfig): string {
  const expanded = expandCardsByCopies(cards, config.copiesPerCard);
  const dpi = config.dpi || 203;
  const wMm = (config.widthIn * 25.4).toFixed(1);
  const hMm = (config.heightIn * 25.4).toFixed(1);
  const pw = Math.round(config.widthIn * dpi);
  const ll = Math.round(config.heightIn * dpi);
  const pad = Math.round(0.05 * dpi);
  const density = Math.min(15, Math.max(1, Math.round((config.thermalDarkness || 18) / 2)));

  const header = [
    `SIZE ${wMm} mm, ${hMm} mm`,
    'GAP 3 mm, 0 mm',
    `DENSITY ${density}`,
    'SPEED 4',
    'DIRECTION 1',
    'REFERENCE 0,0',
  ];

  const blocks: string[] = [];

  for (const card of expanded) {
    const lines = buildLabelTextLines(card, config);
    const cmds: string[] = [...header, 'CLS'];

    const hasQr = config.barcodeType === 'qr';
    const has128 = config.barcodeType === 'code128';
    const qrCell = Math.max(2, Math.min(5, Math.round((Math.min(pw, ll) / 145) * 2)));
    const qrSizeDots = qrCell * 29;

    let textLeft = pad;
    if (hasQr) {
      if (config.codePosition === 'left') {
        cmds.push(`QRCODE ${pad},${pad},M,${qrCell},A,0,"${escapeTsplText(card.id)}"`);
        textLeft = pad + qrSizeDots + 8;
      } else {
        const qrX = Math.max(pad, pw - pad - qrSizeDots);
        cmds.push(`QRCODE ${qrX},${pad},M,${qrCell},A,0,"${escapeTsplText(card.id)}"`);
      }
    }

    let y = pad;
    const headline = [lines.priceText, lines.conditionText].filter(Boolean).join(' ');
    if (headline) {
      cmds.push(`TEXT ${textLeft},${y},"3",0,1,1,"${escapeTsplText(headline.slice(0, 18))}"`);
      y += 28;
    }
    if (lines.nameText) {
      cmds.push(`TEXT ${textLeft},${y},"2",0,1,1,"${escapeTsplText(lines.nameText.slice(0, 22))}"`);
      y += 22;
    }
    if (lines.setLine && y + 18 < ll - pad) {
      cmds.push(`TEXT ${textLeft},${y},"1",0,1,1,"${escapeTsplText(lines.setLine.slice(0, 24))}"`);
      y += 18;
    }
    if (lines.idText && y + 16 < ll - (has128 ? 46 : pad)) {
      cmds.push(`TEXT ${textLeft},${y},"1",0,1,1,"${escapeTsplText(lines.idText)}"`);
    }
    if (has128) {
      const bcH = Math.max(28, Math.round(0.2 * dpi));
      const bcY = Math.max(pad, ll - pad - bcH);
      cmds.push(`BARCODE ${pad},${bcY},"128",${bcH},0,0,1,2,"${escapeTsplText(card.id)}"`);
    }

    cmds.push('PRINT 1,1');
    blocks.push(cmds.join('\r\n'));
  }

  return blocks.join('\r\n') + '\r\n';
}

export function downloadTsplFile(
  cards: CardRecord[],
  config: LabelTemplateConfig,
  batchTitle = 'cardpax-labels'
): void {
  const tspl = generateTsplForCards(cards, config);
  triggerBlobDownload(
    new Blob([tspl], { type: 'text/plain;charset=utf-8' }),
    `${safeFileSlug(batchTitle)}.tspl`
  );
}

/**
 * Draws a single crisp 300 DPI label onto an HTML5 Canvas (for Phomemo / Niimbot / mobile apps).
 */
function drawCanvasLabel(
  ctx: CanvasRenderingContext2D,
  card: CardRecord,
  config: LabelTemplateConfig,
  xPx: number,
  yPx: number,
  dpi: number
): void {
  const w = Math.round(config.widthIn * dpi);
  const h = Math.round(config.heightIn * dpi);
  const pad = Math.round(Math.min(0.06, Math.max(0.03, Math.min(config.widthIn, config.heightIn) * 0.06)) * dpi);
  const lines = buildLabelTextLines(card, config);

  const isBrandColor = config.colorStyle === 'brand_navy';
  const primaryHex = isBrandColor ? '#14213D' : '#000000';
  const mutedHex = isBrandColor ? '#51607A' : '#333333';
  const accentHex = isBrandColor ? '#E04F26' : '#000000';

  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(xPx, yPx, w, h);

  if (config.borderStyle !== 'none' || (config.mediaType === 'sheet' && config.sheet.showCutGuides)) {
    ctx.strokeStyle = config.borderStyle === 'none' ? '#D6D6D6' : isBrandColor ? '#B4BCC8' : '#777777';
    ctx.lineWidth = Math.max(1, Math.round(dpi * 0.007));
    ctx.strokeRect(xPx + 2, yPx + 2, w - 4, h - 4);
  }

  const hasCode = config.barcodeType !== 'none';
  let textX = xPx + pad;
  let textW = w - pad * 2;
  let textBottom = yPx + h - pad;

  if (hasCode) {
    if (config.codePosition === 'bottom' || config.barcodeType === 'code128') {
      const codeH = Math.round(Math.min(h * 0.34, Math.max(0.18 * dpi, h * 0.28)));
      const codeY = yPx + h - pad - codeH;
      textBottom = codeY - Math.round(0.02 * dpi);

      if (config.barcodeType === 'qr') {
        const qr = QRCode.create(card.id || 'CARDPAX', { errorCorrectionLevel: 'M' });
        const size = qr.modules.size;
        const side = Math.min(textW, codeH);
        const mod = side / (size + 2);
        const qx = xPx + pad + (textW - side) / 2;
        ctx.fillStyle = primaryHex;
        for (let r = 0; r < size; r += 1) {
          for (let c = 0; c < size; c += 1) {
            if (qr.modules.get(r, c)) {
              ctx.fillRect(qx + (c + 1) * mod, codeY + (r + 1) * mod, Math.ceil(mod), Math.ceil(mod));
            }
          }
        }
      } else {
        const encoded = encodeCode128B(card.id);
        const modW = textW / encoded.totalModules;
        ctx.fillStyle = primaryHex;
        for (const bar of encoded.bars) {
          ctx.fillRect(xPx + pad + bar.x * modW, codeY, Math.max(1, bar.w * modW), codeH);
        }
      }
    } else {
      const side = Math.min(h - pad * 2, Math.round(w * 0.38));
      const qr = QRCode.create(card.id || 'CARDPAX', { errorCorrectionLevel: 'M' });
      const size = qr.modules.size;
      const mod = side / (size + 2);
      const qx = config.codePosition === 'left' ? xPx + pad : xPx + w - pad - side;
      const qy = yPx + Math.round((h - side) / 2);

      ctx.fillStyle = primaryHex;
      for (let r = 0; r < size; r += 1) {
        for (let c = 0; c < size; c += 1) {
          if (qr.modules.get(r, c)) {
            ctx.fillRect(qx + (c + 1) * mod, qy + (r + 1) * mod, Math.ceil(mod), Math.ceil(mod));
          }
        }
      }

      if (config.codePosition === 'left') {
        textX = xPx + pad + side + Math.round(0.04 * dpi);
      }
      textW = w - pad * 2 - side - Math.round(0.04 * dpi);
    }
  }

  // Clip text region cleanly
  ctx.beginPath();
  ctx.rect(textX, yPx + pad, Math.max(10, textW), Math.max(10, textBottom - (yPx + pad)));
  ctx.clip();

  const scaleFactor =
    config.fontScale === 'large' ? 1.15 : config.fontScale === 'compact' ? 0.86 : 1.0;
  const baseScale = Math.min(1.5, Math.max(0.68, config.heightIn / 0.78)) * scaleFactor;
  const px = (pt: number) => Math.max(10, Math.round((pt * dpi) / 72));

  let cy = yPx + pad;
  ctx.textBaseline = 'top';

  if (lines.brandHeader) {
    const f = px(6 * baseScale);
    ctx.font = `700 ${f}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = accentHex;
    ctx.fillText(lines.brandHeader.toUpperCase(), textX, cy);
    cy += f + 4;
  }

  if (lines.priceText || lines.conditionText) {
    const pf = px(11.5 * baseScale);
    const cf = px(7.5 * baseScale);
    let rx = textX;
    if (lines.priceText) {
      ctx.font = `800 ${pf}px monospace`;
      ctx.fillStyle = primaryHex;
      ctx.fillText(lines.priceText, rx, cy);
      rx += ctx.measureText(lines.priceText).width + 10;
    }
    if (lines.conditionText) {
      ctx.font = `700 ${cf}px monospace`;
      ctx.fillStyle = mutedHex;
      ctx.fillText(lines.conditionText, rx, cy + Math.round((pf - cf) * 0.65));
    }
    cy += pf + 6;
  }

  if (lines.nameText) {
    const nf = px(8.2 * baseScale);
    ctx.font = `700 ${nf}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = primaryHex;
    ctx.fillText(lines.nameText, textX, cy);
    cy += nf + 5;
  }

  const setAndVar = [lines.setLine, lines.variantText].filter(Boolean).join(' · ');
  if (setAndVar) {
    const sf = px(6.6 * baseScale);
    ctx.font = `500 ${sf}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = mutedHex;
    ctx.fillText(setAndVar, textX, cy);
    cy += sf + 5;
  }

  const bottom = [lines.idText, lines.placementText, lines.footerText].filter(Boolean).join(' · ');
  if (bottom) {
    const idf = px(7 * baseScale);
    ctx.font = `700 ${idf}px monospace`;
    ctx.fillStyle = primaryHex;
    ctx.fillText(bottom, textX, cy);
  }

  ctx.restore();
}

/**
 * Exports a crisp 300 DPI PNG label strip (for roll/mobile thermal apps) or sheet page.
 */
export async function exportLabelsToPng(
  cards: CardRecord[],
  config: LabelTemplateConfig,
  batchTitle = 'cardpax-labels'
): Promise<void> {
  const expanded = expandCardsByCopies(cards, config.copiesPerCard);
  if (expanded.length === 0) return;

  const dpi = 300;
  const labelW = Math.round(config.widthIn * dpi);
  const labelH = Math.round(config.heightIn * dpi);
  const gap = Math.round(0.08 * dpi);
  const margin = Math.round(0.12 * dpi);

  // Limit vertical strip height safely for browser canvas limits by arranging into columns if > 16 labels
  const cols =
    config.mediaType === 'sheet'
      ? Math.max(1, config.sheet.cols)
      : expanded.length <= 12
      ? 1
      : Math.min(4, Math.ceil(expanded.length / 12));
  const rows = Math.ceil(expanded.length / cols);

  const canvas = document.createElement('canvas');
  canvas.width = margin * 2 + cols * labelW + (cols - 1) * gap;
  canvas.height = margin * 2 + rows * labelH + (rows - 1) * gap;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable in this browser.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  expanded.forEach((card, idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    const x = margin + c * (labelW + gap);
    const y = margin + r * (labelH + gap);
    drawCanvasLabel(ctx, card, config, x, y, dpi);
  });

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed.'))), 'image/png');
  });
  triggerBlobDownload(blob, `${safeFileSlug(batchTitle)}-300dpi.png`);
}

function csvCell(val: string | number | null | undefined): string {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exports a clean mail-merge CSV compatible with Brother P-touch Editor, DYMO Connect, and Avery Design & Print.
 */
export function exportLabelsToCsv(
  cards: CardRecord[],
  config: LabelTemplateConfig,
  batchTitle = 'cardpax-labels'
): void {
  const expanded = expandCardsByCopies(cards, config.copiesPerCard);
  if (expanded.length === 0) return;

  const headers = [
    'ID',
    'QR_Value',
    'Card_Name',
    'Set',
    'Set_Code',
    'Card_Number',
    'Variant',
    'Condition',
    'Asking_Price',
    'Market_Price',
    'Placement',
    'Label_Batch',
    'Brand_Header',
    'Custom_Footer',
  ];

  const rows = expanded.map((card) => [
    card.id,
    card.id,
    card.name,
    card.set,
    card.set_code || '',
    card.number || '',
    card.variant || '',
    card.condition,
    formatCurrency(card.asking_price),
    formatCurrency(card.market),
    formatPlacement(card.placement),
    card.label_batch || '',
    config.brandHeaderText || 'CardPax',
    config.customFooterText || '',
  ]);

  const csv = [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join(
    '\r\n'
  );

  triggerBlobDownload(
    new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }),
    `${safeFileSlug(batchTitle)}-mailmerge.csv`
  );
}
