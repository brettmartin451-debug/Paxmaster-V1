/**
 * Single shared source of truth for payment methods across Sell flow,
 * Table checkout, Sold Ledger, and CSV export (Stage 1A.5).
 */
export const PAYMENT_METHODS = [
  'Cash',
  'Venmo',
  'Zelle',
  'CashApp',
  'PayPal',
  'Card',
  'Trade',
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

const PAYMENT_METHOD_BY_LOWER = new Map<string, PaymentMethod>(
  PAYMENT_METHODS.map((method) => [method.toLowerCase(), method])
);

const PAYMENT_NOTE_PATTERN = new RegExp(
  `\\[(${PAYMENT_METHODS.map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\]`,
  'i'
);

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === 'string' && PAYMENT_METHOD_BY_LOWER.has(value.trim().toLowerCase());
}

/**
 * Extracts canonical payment method tag (e.g. "[CashApp]", "[PayPal]") from a card's sold_note.
 * Returns empty string if no recognized tag is present.
 */
export function parsePaymentMethodFromNote(note: string | null | undefined): PaymentMethod | '' {
  if (!note || typeof note !== 'string') return '';
  const match = note.match(PAYMENT_NOTE_PATTERN);
  if (!match) return '';
  return PAYMENT_METHOD_BY_LOWER.get(match[1].toLowerCase()) ?? '';
}
