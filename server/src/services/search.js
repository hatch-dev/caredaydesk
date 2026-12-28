// The top bar's search for everything but patients (those have their own search, services/patients.js). Each kind comes
// from its own list, so the module switches and who may see what are the same as on that page. Staff who can open
// patients find documents by number; the lab, pharmacy and accounts, who can't, also by the patient's name.
import { moduleOn } from '../lib/records.js';
import { listInvoices } from './invoiceList.js';
import { listOrders } from './lab.js';
import { listPrescriptions } from './pharmacy.js';
import { listPurchaseOrders, searchMedicines } from './stock.js';

const MOST = 5;
const granted = (v) => v !== false && v !== 'none' && v !== 0 && v != null;

/** GET /search?q=: [{ key, label, items: [{ id, title, detail, path }] }], only the kinds with something found. */
export async function searchRecords(clinic, user, text) {
  const q = String(text ?? '').trim().slice(0, 60);
  const may = (...keys) => keys.some((k) => granted(user.permissions?.[k]));
  if (q.length < 2) return { groups: [] };
  const byNumber = /\d/.test(q) || !may('patients.view');
  const row = (path) => (x) => ({ id: x.id, title: x.number, detail: [x.patient?.name, x.paymentStateLabel ?? x.statusLabel].filter((v) => typeof v === 'string' && v).join(' · '), path: `${path}/${x.id}` });
  const jobs = [];
  if (byNumber && may('billing.invoices')) {
    jobs.push(['invoices', 'Invoices', () => listInvoices(clinic, user, { q, issued: '1' }).then((r) => r.invoices.map(row('invoices')))]);
  }
  if (byNumber && moduleOn(clinic, 'lab') && may('lab.orders', 'lab.verify', 'clinical.view')) {
    jobs.push(['lab', 'Lab orders', () => listOrders(clinic, user, { q, tab: 'all' }).then((r) => r.orders.map(row('lab/orders')))]);
  }
  if (moduleOn(clinic, 'pharmacy')) {
    if (byNumber && may('pharmacy.dispense', 'clinical.view')) {
      jobs.push(['prescriptions', 'Prescriptions', () => listPrescriptions(clinic, user, { q, tab: 'all' }).then((r) => r.prescriptions.map(row('prescriptions')))]);
    }
    if (may('pharmacy.stock')) {
      jobs.push(['medicines', 'Medicines', () => searchMedicines(clinic, user, q).then((r) => r.medicines.map((m) => ({ id: m.id, title: m.name, detail: `${m.onHand} ${m.unit} in stock`, path: `stock/${m.id}` })))]);
    }
    if (byNumber && may('pharmacy.stock', 'finance.approve')) {
      jobs.push(['orders', 'Purchase orders', () => listPurchaseOrders(clinic, user, { q }).then((r) => r.orders.map((o) => ({ id: o.id, title: o.number, detail: [o.supplier?.name ?? o.supplier, o.statusLabel].filter((v) => typeof v === 'string' && v).join(' · '), path: `purchase-orders/${o.id}` })))]);
    }
  }
  const groups = await Promise.all(jobs.map(async ([key, label, find]) => ({ key, label, items: (await find()).slice(0, MOST) })));
  return { groups: groups.filter((g) => g.items.length) };
}
