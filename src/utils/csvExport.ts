import type { CardRecord } from '../types/catalog';
import { formatPlacement, formatStatus, isLocatedCard, todayISO } from './catalogUtils';

/**
 * Escapes a single CSV cell safely, mitigating spreadsheet formula injection
 * (=, +, -, @, tab, carriage return) while preserving numeric values cleanly.
 */
function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildCsvContent(headers: string[], rows: unknown[][]): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  // UTF-8 BOM ensures Excel opens special characters (Pokémon, Japanese names) cleanly
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function triggerCsvDownload(csvContent: string, filename: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function parsePaymentFromNote(note: string | null | undefined): string {
  if (!note) return '';
  const match = note.match(/\[(Cash|Venmo|Zelle|Card|Trade)\]/i);
  return match ? match[1] : '';
}

export function exportSoldLedgerCsv(soldCards: CardRecord[], rangeLabel?: string): number {
  const headers = [
    'ID',
    'Sold Date',
    'Transaction ID',
    'Payment Method',
    'Card Name',
    'Set',
    'Number',
    'Variant',
    'Condition',
    'Sold Price',
    'Cost Basis',
    'Realized Profit',
    'Market At Sale',
    'Date Added',
    'Sold Note',
  ];

  const rows = soldCards.map((card) => {
    const soldPrice = typeof card.sold_price === 'number' && Number.isFinite(card.sold_price)
      ? Math.round(card.sold_price * 100) / 100
      : null;
    const costBasis = typeof card.cost_basis === 'number' && Number.isFinite(card.cost_basis)
      ? Math.round(card.cost_basis * 100) / 100
      : null;
    const profit =
      soldPrice !== null && costBasis !== null
        ? Math.round((soldPrice - costBasis) * 100) / 100
        : null;
    const mkt = card.market_at_sale ?? card.market ?? null;

    return [
      card.id,
      card.sold_date || '',
      card.sold_txn || '',
      parsePaymentFromNote(card.sold_note),
      card.name,
      card.set,
      card.number || '',
      card.variant || '',
      card.condition,
      soldPrice !== null ? soldPrice.toFixed(2) : '',
      costBasis !== null ? costBasis.toFixed(2) : '',
      profit !== null ? profit.toFixed(2) : '',
      typeof mkt === 'number' && Number.isFinite(mkt) ? mkt.toFixed(2) : '',
      card.date_added || '',
      card.sold_note || '',
    ];
  });

  const slug = rangeLabel ? `_${rangeLabel.replace(/[^a-zA-Z0-9_-]/g, '')}` : '';
  const csv = buildCsvContent(headers, rows);
  triggerCsvDownload(csv, `CardPax_Sold_Ledger${slug}_${todayISO()}.csv`);
  return soldCards.length;
}

export function formatActiveInventoryCsvPlacement(card: CardRecord): string {
  if (!isLocatedCard(card)) {
    return card.placement ? `Unlocated (${formatPlacement(card.placement)})` : 'Unlocated';
  }
  return formatPlacement(card.placement);
}

export function buildActiveInventoryCsv(cards: readonly CardRecord[]): {
  csv: string;
  count: number;
} {
  const active = cards
    .filter((c) => c.status === 'in_stock' || c.status === 'on_hold')
    .sort((a, b) => a.id.localeCompare(b.id));

  const headers = [
    'ID',
    'Card Name',
    'Set',
    'Set Code',
    'Number',
    'Variant',
    'Condition',
    'Status',
    'Placement',
    'Market Value',
    'Asking Price',
    'Cost Basis',
    'Unrealized Margin',
    'Date Added',
    'Label Status',
    'Hold For',
    'Basis Note',
    'Notes',
  ];

  const rows = active.map((card) => {
    const market = typeof card.market === 'number' && Number.isFinite(card.market) ? card.market : 0;
    const asking =
      typeof card.asking_price === 'number' && Number.isFinite(card.asking_price)
        ? card.asking_price
        : null;
    const cost =
      typeof card.cost_basis === 'number' && Number.isFinite(card.cost_basis)
        ? card.cost_basis
        : null;
    const margin = asking !== null && cost !== null ? asking - cost : null;

    return [
      card.id,
      card.name,
      card.set,
      card.set_code || '',
      card.number || '',
      card.variant || '',
      card.condition,
      formatStatus(card.status),
      formatActiveInventoryCsvPlacement(card),
      market.toFixed(2),
      asking !== null ? asking.toFixed(2) : '',
      cost !== null ? cost.toFixed(2) : '',
      margin !== null ? margin.toFixed(2) : '',
      card.date_added || '',
      card.label_status || '',
      card.hold_for || '',
      card.basis_note || '',
      card.notes || '',
    ];
  });

  return {
    csv: buildCsvContent(headers, rows),
    count: active.length,
  };
}

export function exportActiveInventoryCsv(cards: CardRecord[]): number {
  const { csv, count } = buildActiveInventoryCsv(cards);
  triggerCsvDownload(csv, `CardPax_Active_Inventory_${todayISO()}.csv`);
  return count;
}
