import type { Locale } from '../common/locale';
import type { RiderEarning } from '../database/entities';
import { fixed2 } from '../finance/finance.util';

const HEAD: Record<Locale, string[]> = {
  en: ['Period start (UTC)', 'Rider', 'Warehouse', 'Order', 'Leg', 'For', 'Parcels', 'Rate (USD)', 'Amount (USD)', 'Status', 'Earned (UTC)', 'Paid (UTC)', 'Payment reference', 'Void reason'],
  fr: ['Début de période (UTC)', 'Livreur', 'Entrepôt', 'Commande', 'Étape', 'Pour', 'Colis', 'Tarif (USD)', 'Montant (USD)', 'Statut', 'Gagné le (UTC)', 'Payé le (UTC)', 'Référence de paiement', 'Motif d’annulation'],
};
const LEG: Record<Locale, Record<string, string>> = {
  en: { pickup: 'Pickup', delivery: 'Delivery', express: 'Express', return_pickup: 'Return pickup', return_to_seller: 'Return to seller', replacement_delivery: 'Replacement delivery' },
  fr: { pickup: 'Collecte', delivery: 'Livraison', express: 'Express', return_pickup: 'Collecte de retour', return_to_seller: 'Retour au vendeur', replacement_delivery: 'Livraison de remplacement' },
};
const BASIS: Record<Locale, Record<string, string>> = { en: { pickup: 'Pickup', delivery: 'Delivery' }, fr: { pickup: 'Collecte', delivery: 'Livraison' } };
const STATUS: Record<Locale, Record<string, string>> = {
  en: { pending: 'Pending', approved: 'Approved', paid: 'Paid', voided: 'Voided' },
  fr: { pending: 'En attente', approved: 'Approuvé', paid: 'Payé', voided: 'Annulé' },
};

export interface CsvEarning extends RiderEarning {
  riderName: string;
  hubName: string;
}

/** The rows of the pay export (heading first), in the language of whoever asked. Names and references are never translated. */
export function earningsCsvRows(items: CsvEarning[], locale: Locale): (string | number | null)[][] {
  const l = locale === 'fr' ? 'fr' : 'en';
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : '');
  return [
    HEAD[l],
    ...items.map((e) => [
      iso(e.periodStart),
      e.riderName,
      e.hubName,
      e.orderReference,
      LEG[l][e.kind] ?? e.kind,
      BASIS[l][e.basis] ?? e.basis,
      e.parcels,
      fixed2(e.rateUsd),
      fixed2(e.amountUsd),
      STATUS[l][e.status] ?? e.status,
      iso(e.earnedAt),
      iso(e.paidAt),
      e.paidRef ?? '',
      e.voidReason ?? '',
    ]),
  ];
}
