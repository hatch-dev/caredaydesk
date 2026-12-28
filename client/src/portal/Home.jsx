// The patient's Home (/my/home): the next visit with its actions, a to-do list (bills to pay, plans to review, forms
// to fill, each with its button), and visits over the last 12 months. Built from the same data as My bookings and Bills & records.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { ChartCard, ColumnChart, SrTable } from '../components/charts.jsx';
import { SignedIn } from './My.jsx';
import { dateLabel, money, PortalPage, Skeleton, usePortal } from './kit.jsx';
import { DayStatus, RateDialog } from './VisitDay.jsx';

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

/** One thing waiting for the patient, with the button that does it. */
function Todo({ icon, tone, title, detail, to, onClick, action, primary = false }) {
  return (
    <li className="ph-todo-row">
      <span className={`ph-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={18} /></span>
      <span className="ph-todo-text"><b>{title}</b><small>{detail}</small></span>
      {onClick ? <button type="button" className="btn sm" onClick={onClick}>{action}</button> : <Link className={`btn sm ${primary ? 'primary' : ''}`} to={to}>{action}</Link>}
    </li>
  );
}

function HomeBody() {
  const bookings = usePortal('/bookings');
  const bills = usePortal('/bills');
  const messages = usePortal('/messages');
  const [rating, setRating] = useState(null);
  const error = bookings.error || bills.error;
  if (error) return <ErrorBox error={error} onRetry={() => { bookings.reload(); bills.reload(); }} />;
  if (!bookings.data || !bills.data) return <Skeleton kind="list" />;
  const b = bookings.data;
  const next = b.upcoming[0];
  const owed = bills.data.balances;
  const plans = bills.data.plans;
  const forms = b.upcoming.flatMap((x) => (x.forms ?? []).map((form) => ({ form, booking: x })));
  const lastClinic = (next ?? b.past[0])?.clinic?.slug;
  const months = lastMonths();
  const visits = months.map((m) => ({ key: m, short: MONTH(m), label: MONTH_LONG(m), count: b.past.filter((x) => x.status === 'completed' && x.date.startsWith(m)).length }));
  const total = visits.reduce((s, v) => s + v.count, 0);
  // The newest visit that can still be rated; follow-ups the clinic set that aren't booked; answers not read yet.
  const rate = b.past.find((x) => x.canRate);
  const unread = (messages.data?.threads ?? []).filter((t) => t.unread > 0);
  const todo = owed.length + plans.length + forms.length + b.followUps.length + unread.length + (rate ? 1 : 0);

  return (
    <div className="ph-stack">
      <div className="ph-grid">
        <section className="pt-card ph-next" aria-labelledby="ph-next-h">
          <div className="ph-card-top">
            <h2 id="ph-next-h" className="pt-card-h"><span className="pt-ic teal"><Icon name="calendarCheck" size={16} /></span>Your next visit</h2>
            {b.upcoming.length > 1 && <Link to="/my" className="ph-more">{b.upcoming.length} upcoming · See all</Link>}
          </div>
          {next ? (
            <>
              <div className="ph-next-body">
                <div className="pt-date-tile" aria-hidden="true">
                  <span className="pt-date-month">{dateLabel(next.date, { month: 'short' })}</span>
                  <b className="pt-date-day">{Number(next.date.slice(8))}</b>
                  <span className="pt-date-wday">{dateLabel(next.date, { weekday: 'short' })}</span>
                </div>
                <div className="ph-next-main">
                  <span className="ph-next-when">{dateLabel(next.date, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
                  <b className="ph-next-time">{next.time} – {next.endTime}</b>
                  <b className="ph-next-svc">{next.service}</b>
                  <span className="ph-meta"><Icon name="user" size={14} />{next.practitioner} · for {next.forSelf ? 'you' : next.patient}</span>
                  <span className="ph-meta"><Icon name="hospital" size={14} />{next.clinic.name}</span>
                </div>
              </div>
              <DayStatus b={next} onChange={bookings.reload} />
              <div className="ph-next-actions">
                <Link className="btn primary" to="/my">View booking</Link>
                {next.canReschedule && <Link className="btn" to={`/book/${next.clinic.slug}/${next.serviceIds}/time?with=${next.practitionerId}&reschedule=${next.id}`}><Icon name="calendar" size={15} />Reschedule</Link>}
              </div>
            </>
          ) : (
            <div className="ph-next-empty">
              <span className="pt-ic teal lg" aria-hidden="true"><Icon name="calendar" size={22} /></span>
              <p><b>No visit booked</b><span className="muted">Book a check-up or treatment and it shows here.</span></p>
              <Link className="btn primary" to={lastClinic ? `/book/${lastClinic}` : '/book'}><Icon name="plus" size={15} />Book an appointment</Link>
            </div>
          )}
        </section>

        <section className="pt-card ph-todo" aria-labelledby="ph-todo-h">
          <div className="ph-card-top">
            <h2 id="ph-todo-h" className="pt-card-h"><span className="pt-ic amber"><Icon name="listChecks" size={16} /></span>To do</h2>
            {todo > 0 && <span className="pt-tab-count">{todo}</span>}
          </div>
          {todo ? (
            <ul className="ph-todo-list">
              {unread.map((t) => (
                <Todo key={`${t.slug}-${t.patientId}`} icon="message" tone="teal" title={`${t.clinic} answered you`} detail={t.self ? 'Your question' : `Your question for ${t.patient}`} to={`/my/messages?with=${t.slug}:${t.patientId}`} action="Read" primary />
              ))}
              {b.followUps.map((f) => (
                <Todo key={f.id} icon="calendar" tone="teal" title={`Book your follow-up`} detail={`${f.label} · due ${dateLabel(f.date)}${f.forSelf ? '' : ` · for ${f.patient}`} · ${f.clinic}`}
                  to={f.serviceId ? `/book/${f.slug}/${f.serviceId}` : `/book/${f.slug}`} action="Book" />
              ))}
              {owed.map((x) => (
                <Todo key={x.slug} icon="receipt" tone="rose" title={`Pay ${money(x.due, x.currency)}`} detail={`${x.count} ${x.count === 1 ? 'bill' : 'bills'} · ${x.clinic}`} to="/my/bills" action="Pay" primary />
              ))}
              {plans.map((p) => (
                <Todo key={p.id} icon="clipboard" tone="violet" title="Review a treatment plan" detail={`${p.title} · ${p.clinic}`} to={`/my/plans/${p.id}`} action="Review" />
              ))}
              {forms.map(({ form, booking }) => (
                <Todo key={`${booking.id}-${form.id}`} icon="file" tone="blue" title={`Fill in ${form.title}`} detail={`Before your ${booking.service} visit on ${dateLabel(booking.date)}`} to={`/my/bookings/${booking.id}/forms/${form.id}`} action="Fill in" />
              ))}
              {rate && <Todo icon="sparkle" tone="amber" title="How was your visit?" detail={`${rate.service} with ${rate.practitioner}, ${dateLabel(rate.date)}`} onClick={() => setRating(rate)} action="Rate" />}
            </ul>
          ) : (
            <div className="ph-all-set">
              <span className="ph-ic green" aria-hidden="true"><Icon name="check" size={18} /></span>
              <p><b>You’re all set</b><span className="muted">No bills to pay, plans to review or forms to fill in.</span></p>
            </div>
          )}
          {messages.data?.threads.length > 0 && <p className="ph-ask"><Link to="/my/messages"><Icon name="message" size={15} /> Ask the clinic a question</Link></p>}
          {rating && <RateDialog b={rating} onClose={() => setRating(null)} onDone={() => { setRating(null); bookings.reload(); }} />}
        </section>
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
    </div>
  );
}

export function MyHome() {
  return (
    <SignedIn title="Home" subtitle="Your next visit and anything waiting for you" tabs wide>
      <PortalPage title="Home" subtitle="Your next visit and anything waiting for you" tabs wide>
        <HomeBody />
      </PortalPage>
    </SignedIn>
  );
}
