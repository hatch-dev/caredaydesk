// The printed lab report: the clinic's letterhead, who it is for, every result against its normal range (one outside it
// is marked in words, so it also shows in black and white), and who entered and released it. The clinic prints it from
// the lab order, the patient from the portal.
const shortDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const ageOf = (dob, on) => {
  const [y, m, d] = dob.split('-').map(Number);
  const years = on.getFullYear() - y - (on.getMonth() + 1 < m || (on.getMonth() + 1 === m && on.getDate() < d) ? 1 : 0);
  return years > 0 ? `${years} year${years === 1 ? '' : 's'}` : '';
};

export default function LabReport({ data, timezone }) {
  const { order: o, items, samples, letterhead: head } = data;
  const p = o.patient;
  const at = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: timezone }) : '');
  const taken = samples.filter((s) => s.status === 'collected');
  const contact = [head.phone, head.email].filter(Boolean).join(' · ');
  const born = p.dateOfBirth && [ageOf(p.dateOfBirth, new Date(o.releasedAt)), `born ${shortDay(p.dateOfBirth)}`].filter(Boolean).join(', ');
  const outside = items.some((i) => i.components.some((c) => c.flag && c.flag !== 'normal'));
  return (
    <div className="es lr">
      <header className="es-head">
        {head.logo && <img src={head.logo} alt="" />}
        <div className="es-clinic">
          <strong>{head.clinic}</strong>
          {head.address && <span>{head.address}</span>}
          {contact && <span>{contact}</span>}
        </div>
        <div className="es-doc">
          <h1>Lab report</h1>
          <span>{o.number}</span>
          {o.amendedAt && <span><b>Corrected {at(o.amendedAt)}</b></span>}
        </div>
      </header>
      <div className="es-who">
        <div><small>Patient</small><strong>{p.name}</strong><span>{[p.patientNo, p.gender].filter(Boolean).join(' · ')}</span>{born && <span>{born}</span>}</div>
        <div><small>Ordered by</small><strong>{o.practitioner}</strong>{head.qualifications && <span>{head.qualifications}</span>}{head.registrationNo && <span>Reg. no. {head.registrationNo}</span>}</div>
        <dl className="lr-when">
          <div><dt>Ordered</dt><dd>{at(o.orderedAt)}</dd></div>
          {taken.length > 0 && <div><dt>Collected</dt><dd>{at(taken[0].at)}</dd></div>}
          <div><dt>Reported</dt><dd>{at(o.releasedAt)}</dd></div>
          {taken.length > 0 && <div><dt>Sample</dt><dd>{taken.map((s) => s.code).join(', ')}</dd></div>}
        </dl>
      </div>
      <table>
        <thead><tr><th>Test</th><th>Result</th><th>Unit</th><th>Normal range</th></tr></thead>
        {/* Repeated on every page, so a loose second page still says whose it is. */}
        <tfoot><tr><td colSpan={4}>{[p.name, p.patientNo, o.number].filter(Boolean).join(' · ')}</td></tr></tfoot>
        {items.map((i) => (
          <tbody key={i.id}>
            <tr className="es-stage"><td colSpan={4}>{i.name}{i.sampleType && <small>{i.sampleType}</small>}{i.version > 1 && <small>Corrected</small>}</td></tr>
            {i.components.map((c) => (
              <tr key={c.key} className={c.flag && c.flag !== 'normal' ? `lr-out ${c.flag}` : ''}>
                <td>{c.name}</td>
                <td><b>{c.value || '—'}</b>{c.flag && c.flag !== 'normal' && <em>{c.flagLabel}</em>}</td>
                <td>{c.unit}</td>
                <td>{c.range || '—'}</td>
              </tr>
            ))}
            {i.comment ? <tr><td colSpan={4} className="lr-note">{i.components.length > 0 && <b>Comment: </b>}{i.comment}</td></tr>
              : !i.components.length && <tr><td colSpan={4} className="lr-note">See the attached report.</td></tr>}
          </tbody>
        ))}
      </table>
      <div className="es-end">
        <p className="es-note">{outside && 'Results outside the normal range are marked. '}Your practitioner can tell you what these results mean for you.</p>
        <div className="es-sign lr-sign">
          {o.enteredBy && <span><strong>{o.enteredBy}</strong>Results entered by</span>}
          {o.releasedBy && <span><strong>{o.releasedBy}</strong>Checked and released by</span>}
        </div>
        <p className="lr-end">End of report</p>
      </div>
    </div>
  );
}
