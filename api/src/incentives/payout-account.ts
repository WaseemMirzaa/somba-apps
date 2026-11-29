/**
 * The rider's mobile-money payout account as pure functions (no I/O): the number (E.164, DRC), the network (a pawaPay provider
 * code), the mask the warehouse side sees. `docs/contracts/rider-incentives.md` section 9.
 */

/** The networks of the DRC pawaPay pays to, by provider code, with the label every client shows. */
export const PAYOUT_OPERATORS = ['AIRTEL_COD', 'ORANGE_COD', 'VODACOM_MPESA_COD', 'AFRICELL_COD'] as const;
export type PayoutOperator = (typeof PAYOUT_OPERATORS)[number];

export const OPERATOR_LABELS: Record<PayoutOperator, string> = {
  AIRTEL_COD: 'Airtel Money',
  ORANGE_COD: 'Orange Money',
  VODACOM_MPESA_COD: 'M-Pesa (Vodacom)',
  AFRICELL_COD: 'Africell Money',
};

export const isOperator = (v: unknown): v is PayoutOperator => typeof v === 'string' && (PAYOUT_OPERATORS as readonly string[]).includes(v);

export const BAD_NUMBER = 'Enter a valid DRC mobile number, like +243 81 234 5678.';

/**
 * A DRC mobile number as E.164 (`+243` and nine digits, the first of them 8 or 9), or null when it is not one. Accepts the forms people
 * type: `+243 81 234 5678`, `0812345678`, `243812345678`, `00243812345678`, `812345678`, with spaces, dots, dashes or brackets.
 */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (!/^[\d\s+().-]{6,24}$/.test(raw.trim())) return null;
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('243')) d = d.slice(3);
  else if (d.startsWith('0')) d = d.slice(1);
  return /^[89]\d{8}$/.test(d) ? `+243${d}` : null;
}

/** `+243 81 234 5678`: how a number reads on a screen the person owns (the rider, finance). */
export function formatPhone(e164: string | null | undefined): string {
  const m = /^\+243(\d{2})(\d{3})(\d{4})$/.exec(e164 ?? '');
  return m ? `+243 ${m[1]} ${m[2]} ${m[3]}` : (e164 ?? '');
}

/** `+243 81 ••• ••78`: what a person who must not read the number sees (warehouse staff, lists, notices, audit). */
export function maskPhone(e164: string | null | undefined): string {
  const m = /^\+243(\d{2})\d{5}(\d{2})$/.exec(e164 ?? '');
  return m ? `+243 ${m[1]} ••• ••${m[2]}` : '';
}

/**
 * A first guess at the network from the DRC prefixes (081-083 Vodacom, 084/085/089 Orange, 090/091 Africell, 097-099 Airtel). Only a
 * hint for a screen that offers a choice when pawaPay is not connected; pawaPay's own prediction wins when it is.
 */
export function guessOperator(e164: string | null | undefined): PayoutOperator | null {
  const m = /^\+243(\d{2})/.exec(e164 ?? '');
  if (!m) return null;
  const p = `0${m[1]}`;
  if (['081', '082', '083'].includes(p)) return 'VODACOM_MPESA_COD';
  if (['084', '085', '089'].includes(p)) return 'ORANGE_COD';
  if (['090', '091'].includes(p)) return 'AFRICELL_COD';
  if (['097', '098', '099'].includes(p)) return 'AIRTEL_COD';
  return null;
}
