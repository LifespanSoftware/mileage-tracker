import assert from 'node:assert/strict';
import { searchWords, searchList, tripText, fuelText } from '../src/search.js';

assert.deepEqual(searchWords('  Bristol  VAN '), ['bristol', 'van']);
assert.deepEqual(searchWords(''), []);

const vehicles = [{ id: 'v1', name: 'Ford Focus AB12 CDE' }, { id: 'v2', name: 'Transit van', deleted: true }];
const trips = [
  { id: 'a', tripDate: '2026-10-02', description: 'Site visit, Newport', startOdometer: 41250, endOdometer: 41292.5, miles: 42.5, vehicleId: 'v1' },
  { id: 'b', tripDate: '2026-11-05', description: 'Delivery, Bristol', miles: 88, vehicleId: 'v2' },
  { id: 'c', tripDate: '2026-11-06', description: '', miles: 10 },
];
const find = (q) => searchList(trips, q, (t) => tripText(t, vehicles)).map((t) => t.id);

assert.deepEqual(find(''), ['a', 'b', 'c'], 'an empty search shows everything');
assert.deepEqual(find('bristol'), ['b'], 'description, any case');
assert.deepEqual(find('transit'), ['b'], 'vehicle name, even of a removed vehicle');
assert.deepEqual(find('newport focus'), ['a'], 'every word has to match');
assert.deepEqual(find('newport van'), [], 'not just some of them');
assert.deepEqual(find('november'), ['b', 'c'], 'month name');
assert.deepEqual(find('2026-10-02'), ['a'], 'ISO date');
assert.deepEqual(find('05/11/2026'), ['b'], 'UK date');
assert.deepEqual(find('thu'), ['b'], 'weekday as shown in the list');
assert.deepEqual(find('41292.5'), ['a'], 'odometer reading');
assert.deepEqual(find('88.0'), ['b'], 'miles as shown');
assert.deepEqual(find('business journey'), ['c'], 'an entry without a description matches what the list shows');

const fuel = [
  { id: 'f1', purchaseDate: '2026-11-29', description: 'TESCO EXTRA', amountPence: 5919, litres: 42.31, vehicleId: 'v2' },
  { id: 'f2', purchaseDate: '2026-10-01', description: 'Shell', amountPence: 123456, litres: null, vehicleId: 'v1' },
];
const findFuel = (q) => searchList(fuel, q, (f) => fuelText(f, vehicles)).map((f) => f.id);
assert.deepEqual(findFuel('tesco'), ['f1']);
assert.deepEqual(findFuel('59.19'), ['f1'], 'amount without the pound sign');
assert.deepEqual(findFuel('£1,234.56'), ['f2'], 'amount as shown');
assert.deepEqual(findFuel('1234.56'), ['f2'], 'amount without thousands separator');
assert.deepEqual(findFuel('42.31'), ['f1'], 'litres');
assert.deepEqual(findFuel('focus october'), ['f2']);

console.log('search tests passed');
