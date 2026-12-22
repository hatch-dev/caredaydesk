// The admin dashboard's overview (S03): four charts of the clinics on CareDayDesk, from GET /dashboard's `charts`.
// Business figures only, no patient or clinical data. Same chart pieces as the clinic Dashboard.
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';
import { BarList, ChartCard, ColumnChart, SrTable } from '../components/charts.jsx';

const monthOf = (key, month) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-GB', { month, year: month === 'long' ? 'numeric' : undefined, timeZone: 'UTC' });
const clinics = (n) => `${n} clinic${n === 1 ? '' : 's'}`;

export default function AdminCharts({ charts }) {
  const months = charts.months.map((m) => ({ ...m, short: monthOf(m.key, 'short'), label: monthOf(m.key, 'long') }));
  const added = months.reduce((s, m) => s + m.count, 0);
  const live = charts.onboarding.find((s) => s.key === 'live').count;
  const range = `${monthOf(charts.months[0].key, 'short')} ${charts.months[0].key.slice(0, 4)} – ${monthOf(charts.months[11].key, 'short')} ${charts.months[11].key.slice(0, 4)}`;
  return (
    <section className="hc" aria-labelledby="ac-title">
      <div className="hc-head">
        <div>
          <h2 id="ac-title">Overview</h2>
          <p className="muted small">All clinics on CareDayDesk</p>
        </div>
        <Link to="/clinics" className="card-link">All clinics <Icon name="chevron" size={16} /></Link>
      </div>
      <div className="hc-grid">
        <ChartCard
          id="ac-added" icon="building" tone="primary" title="Clinics added, last 12 months"
          value={added} sub={`${range} · ${clinics(charts.total)} in all`}
          table={<SrTable caption="Clinics added by month" head={['Month', 'Clinics added']} rows={months.map((m) => [m.label, m.count])} />}
        >
          <ColumnChart rows={months} unit="Clinics added" empty="No clinics added in these 12 months." />
        </ChartCard>

        <ChartCard
          id="ac-status" icon="activity" tone="warn" title="Clinics by status"
          value={charts.total} sub={charts.total === 1 ? 'clinic in all' : 'clinics in all'}
          table={<SrTable caption="Clinics by status" head={['Status', 'Clinics']} rows={charts.statuses.map((s) => [s.label, s.count])} />}
        >
          <BarList rows={charts.statuses} label="Clinics" empty="No clinics yet." />
        </ChartCard>

        <ChartCard
          id="ac-plans" icon="card" tone="success" title="Clinics by plan"
          value={charts.seats.used} sub={`practitioner seats in use, of ${charts.seats.total}`}
          table={<SrTable caption="Clinics by plan" head={['Plan', 'Clinics']} rows={charts.plans.map((p) => [p.label, p.count])} />}
        >
          <BarList rows={charts.plans} label="Clinics" empty="No clinics yet." />
        </ChartCard>

        <ChartCard
          id="ac-onboarding" icon="users" tone="violet" title="Owner onboarding"
          value={live} sub={`of ${clinics(charts.liveCount)} fully set up (suspended left out)`}
          table={<SrTable caption="Owner onboarding" head={['Stage', 'Clinics']} rows={charts.onboarding.map((s) => [s.label, s.count])} />}
        >
          <BarList rows={charts.onboarding} label="Clinics" empty="No clinics yet." />
        </ChartCard>
      </div>
    </section>
  );
}
