// Searching the Journeys and Fuel lists. Every word typed has to appear somewhere in an entry:
// its description, vehicle, date (as shown, as 2026-11-30 or 30/11/2026), miles, odometer or amount.
import { fmtDate, fmtMiles, fmtPounds, monthName } from './util.js';
import { vehicleName } from './vehicles.js';

/** "  Bristol  VAN " → ['bristol', 'van'] */
export const searchWords = (query) => String(query || '').toLowerCase().split(/\s+/).filter(Boolean);

function dateText(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return [iso, `${d}/${m}/${y}`, fmtDate(iso, { weekday: true }), monthName(iso)].join(' ');
}

export function tripText(trip, vehicles = []) {
  return [
    trip.description || 'Business journey',
    vehicleName(vehicles, trip.vehicleId),
    dateText(trip.tripDate),
    fmtMiles(trip.miles), String(trip.miles ?? ''),
    trip.startOdometer ?? '', trip.endOdometer ?? '',
  ].join(' ').toLowerCase();
}

export function fuelText(purchase, vehicles = []) {
  const pounds = ((Number(purchase.amountPence) || 0) / 100).toFixed(2);
  return [
    purchase.description || 'Fuel',
    vehicleName(vehicles, purchase.vehicleId),
    dateText(purchase.purchaseDate),
    fmtPounds(purchase.amountPence), pounds,
    purchase.litres ?? '',
  ].join(' ').toLowerCase();
}

/** The entries whose text contains every word of the query (all of them when it's empty). */
export function searchList(list, query, toText) {
  const words = searchWords(query);
  if (!words.length) return list;
  return list.filter((item) => {
    const text = toText(item);
    return words.every((w) => text.includes(w));
  });
}
