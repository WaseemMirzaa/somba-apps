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
  'Incentive adjusted': 'Prime ajustée',
  'Incentive cancelled': 'Prime annulée',
  'Payout number changed': 'Numéro de versement modifié',
  'Rider payout failed': 'Échec du versement au livreur',
};

export const INCENTIVE_BODIES: IncentiveRule[] = [
  [/^\$([\d.]+) for (\d+) parcels? was paid\. Reference (.+)\.$/, (m) => `Versement de ${usd(m[1])} pour ${m[2]} colis. Référence ${m[3]}.`],
  // Rider payouts by mobile money and clawback (R7 / F3)
  [/^\$([\d.]+) was sent to your mobile-money number (\+243 \d{2} ••• ••\d{2})\. Reference (.+)\.$/, (m) => `${usd(m[1])} envoyés sur votre numéro mobile money ${m[2]}. Référence ${m[3]}.`],
  [/^\$([\d.]+) will be deducted from your next payment: the delivery of (\S+) was reversed\.$/, (m) => `${usd(m[1])} seront déduits de votre prochain versement : la livraison de ${m[2]} a été annulée.`],
  [/^The incentive for (\S+) was cancelled: the delivery was reversed\.$/, (m) => `La prime de ${m[1]} a été annulée : la livraison a été annulée.`],
  [/^Your payout number is now (\+243 \d{2} ••• ••\d{2}) \((.+)\)\.$/, (m) => `Votre numéro de versement est maintenant ${m[1]} (${m[2]}).`],
  [/^Finance changed your payout number\. It is now (\+243 \d{2} ••• ••\d{2}) \((.+)\)\.$/, (m) => `Le service financier a modifié votre numéro de versement. Il est maintenant ${m[1]} (${m[2]}).`],
  [/^Your payout number was removed\.$/, () => 'Votre numéro de versement a été supprimé.'],
  [/^Finance removed your payout number\.$/, () => 'Le service financier a supprimé votre numéro de versement.'],
  [/^(\S+) · (.+): (.+)\. The lines are back to approved\.$/, (m) => `${m[1]} · ${m[2]} : ${m[3]}. Les lignes sont de nouveau approuvées.`],
];
