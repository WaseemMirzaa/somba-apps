/**
 * French versions of the notices the rider incentives send (R6 / T2): a rider is told when lines of their pay are marked paid.
 * Merged into the tables of `localize.ts`; `notice-coverage.spec.ts` fails the build when a notice sent from the sources has no entry here or there.
 */

export type IncentiveRule = readonly [RegExp, (m: RegExpExecArray) => string];

const NBSP = '\u00A0';

/** "12.50" -> "12,50 $" (comma decimals, a non-breaking space before the sign). */
const usd = (amount: string): string => {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!m) return `${amount}${NBSP}$`;
  return `${m[1].replace(/\B(?=(\d{3})+(?!\d))/g, NBSP)}${m[2] !== undefined ? `,${m[2]}` : ''}${NBSP}$`;
};

export const INCENTIVE_TITLES: Record<string, string> = {
  'Incentive paid': 'Prime payée',
};

export const INCENTIVE_BODIES: IncentiveRule[] = [
  [/^\$([\d.]+) for (\d+) parcels? was paid\. Reference (.+)\.$/, (m) => `Versement de ${usd(m[1])} pour ${m[2]} colis. Référence ${m[3]}.`],
];
