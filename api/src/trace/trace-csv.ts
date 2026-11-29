import type { Locale } from '../common/locale';
import type { TraceItem } from './trace.service';

const HEAD: Record<Locale, string[]> = {
  en: ['Time (UTC)', 'Rider', 'Order', 'Leg', 'Event', 'Parcels', 'Parcel codes', 'Latitude', 'Longitude', 'Done by', 'Reason', 'Rebuilt from task times'],
  fr: ['Heure (UTC)', 'Livreur', 'Commande', 'Étape', 'Événement', 'Colis', 'Codes des colis', 'Latitude', 'Longitude', 'Fait par', 'Motif', 'Reconstitué à partir des heures de la tâche'],
};

const EVENT: Record<Locale, Record<string, string>> = {
  en: { assigned: 'Assigned', unassigned: 'Taken off', picked_up: 'Picked up', in_transit: 'On the way', delivered: 'Delivered', failed: 'Failed attempt', scanned_in: 'Scanned in at the warehouse', voided: 'Cancelled', returned: 'Returned to seller' },
  fr: { assigned: 'Assignée', unassigned: 'Retirée', picked_up: 'Récupérée', in_transit: 'En route', delivered: 'Livrée', failed: 'Tentative échouée', scanned_in: 'Scannée à l’entrepôt', voided: 'Annulée', returned: 'Renvoyée au vendeur' },
};

const LEG: Record<Locale, Record<string, string>> = {
  en: { pickup: 'Pickup', transfer: 'Transfer', delivery: 'Delivery', express: 'Express', return_pickup: 'Return pickup', return_transfer: 'Return transfer', return_to_seller: 'Return to seller', replacement_delivery: 'Replacement delivery' },
  fr: { pickup: 'Collecte', transfer: 'Transfert', delivery: 'Livraison', express: 'Express', return_pickup: 'Collecte de retour', return_transfer: 'Transfert de retour', return_to_seller: 'Retour au vendeur', replacement_delivery: 'Livraison de remplacement' },
};

const ROLE: Record<Locale, Record<string, string>> = {
  en: { system: 'Automatic', rider: 'Rider' },
  fr: { system: 'Automatique', rider: 'Livreur' },
};

/** The rows of a CSV export (heading first): the columns, in the language of whoever asked. Names and references are never translated. */
export function traceCsvRows(items: TraceItem[], locale: Locale): (string | number | null)[][] {
  const l = locale === 'fr' ? 'fr' : 'en';
  const out: (string | number | null)[][] = [HEAD[l]];
  for (const i of items) {
    out.push([
      new Date(i.at).toISOString(),
      i.riderName ?? '',
      i.orderReference,
      LEG[l][i.kind] ?? i.kind,
      EVENT[l][i.type] ?? i.type,
      i.parcelCount,
      i.parcelIds.join(' '),
      i.lat,
      i.lng,
      i.actorName ?? ROLE[l][i.actorRole ?? ''] ?? i.actorRole ?? '',
      i.reason ?? '',
      i.backfilled ? (l === 'fr' ? 'oui' : 'yes') : '',
    ]);
  }
  return out;
}
