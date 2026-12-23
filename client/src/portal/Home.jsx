// The patient's Home (/my/home): the next visit, what is owed, plans to review and forms to fill, each opening its
// page, and visits over the last 12 months. Built from the same data as My bookings and Bills & records.
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { ChartCard, ColumnChart, SrTable } from '../components/charts.jsx';
import { SignedIn } from './My.jsx';
import { PortalPage, money, usePortal } from './kit.jsx';

const MONTH = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
const MONTH_LONG = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The last 12 months, oldest first, as YYYY-MM. */
function lastMonths(n = 12) {
  const now = new Date();
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

function Tile({ to, icon, tone, label, value, hint }) {
  return (
    <Link to={to} className="ph-tile" aria-label={`${label}: ${value}. ${hint}`}>
      <span className={`ph-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={20} /></span>
      <span className="ph-text">
        <span className="ph-label">{label}</span>
        <strong className="ph-value">{value}</strong>
        <span className="ph-hint">{hint}</span>
      </span>
    </Link>
  );
}

function HomeBody() {
  const bookings = usePortal('/bookings');
  const bills = usePortal('/bills');
  const error = bookings.error || bills.error;
  if (error) return <ErrorBox error={error} onRetry={() => { bookings.reload(); bills.reload(); }} />;
  if (!bookings.data || !bills.data) return <Loading />;
  const b = bookings.data;
  const next = b.upcoming[0];
  const forms = b.upcoming.reduce((n, x) => n + (x.forms?.length ?? 0), 0);
  const formsFor = b.upcoming.find((x) => x.forms?.length);
  const owed = bills.data.balances;
  const plans = bills.data.plans;
  const months = lastMonths();
  const visits = months.map((m) => ({ key: m, short: MONTH(m), label: MONTH_LONG(m), count: b.past.filter((x) => x.status === 'completed' && x.date.startsWith(m)).length }));
  const total = visits.reduce((s, v) => s + v.count, 0);

  return (
    <>
      <div className="ph-tiles">
        <Tile
          to="/my" icon="calendarCheck" tone="teal" label="Next visit"
          value={next ? next.when : 'None booked'}
          hint={next ? `${next.service} · ${next.clinic.name}` : 'Book your next visit any time'}
        />
        <Tile
          to="/my/bills" icon="receipt" tone="amber" label="Bills due"
          value={owed.length ? owed.map((x) => money(x.due, x.currency)).join(' + ') : 'Nothing due'}
          hint={owed.length ? `${owed.reduce((n, x) => n + x.count, 0)} ${owed.reduce((n, x) => n + x.count, 0) === 1 ? 'bill' : 'bills'} to pay` : 'You’re all paid up'}
        />
        <Tile
          to={plans.length === 1 ? `/my/plans/${plans[0].id}` : '/my/bills'} icon="clipboard" tone="violet" label="Plans to review"
          value={plans.length || 'None'} hint={plans.length ? `${plans[0].title} · ${plans[0].clinic}` : 'No treatment plans waiting for you'}
        />
        <Tile
          to={formsFor ? `/my/bookings/${formsFor.id}/forms/${formsFor.forms[0].id}` : '/my'} icon="file" tone="blue" label="Forms to fill"
          value={forms || 'None'} hint={forms ? `Before your ${formsFor.service} visit` : 'Nothing to fill in'}
        />
      </div>
      <div className="ph-chart">
        <ChartCard
          id="ph-visits" icon="activity" tone="primary" title="Your visits, last 12 months"
          value={total} sub={total === 1 ? 'visit completed' : 'visits completed'}
          table={<SrTable caption="Visits by month" head={['Month', 'Visits']} rows={visits.map((v) => [v.label, v.count])} />}
        >
          <ColumnChart rows={visits} unit="Visits" empty="No visits in the last 12 months." />
        </ChartCard>
      </div>
    </>
  );
}

export function MyHome() {
  return (
    <SignedIn title="Home">
      <PortalPage title="Home" subtitle="Your next visit, bills and forms at a glance" tabs>
        <HomeBody />
      </PortalPage>
    </SignedIn>
  );
}
