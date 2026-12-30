// The consultation on paper: everything recorded in a visit, as a report on the clinic's letterhead. A referral letter
// uses the same details under its reason. What wasn't recorded is left out.
import PrintSheet, { Letterhead, PrintAllergies, RxTable, doctorWho, patientWho, printDay } from '../../components/PrintSheet.jsx';

function Part({ title, children }) {
  return children ? <section><h2>{title}</h2>{children}</section> : null;
}
const Text = ({ children }) => (children ? <p className="ps-body">{children}</p> : null);

function LabTable({ labs }) {
  return (
    <table className="ps-labs">
      <thead><tr><th>Test</th><th>Result</th><th>Unit</th><th>Normal range</th></tr></thead>
      {labs.map((t) => (
        <tbody key={t.id}>
          <tr className="es-stage"><td colSpan={4}>{t.name}<small>{[t.number, !t.released && 'Waiting for the result'].filter(Boolean).join(' · ')}</small></td></tr>
          {t.components.map((c) => (
            <tr key={c.key} className={c.flag && c.flag !== 'normal' ? `lr-out ${c.flag}` : ''}>
              <td>{c.name}</td><td><b>{c.value}</b>{c.flag && c.flag !== 'normal' && <em>{c.flagLabel}</em>}</td><td>{c.unit}</td><td>{c.range || '—'}</td>
            </tr>
          ))}
          {t.comment && <tr><td colSpan={4}><b>Comment: </b>{t.comment}</td></tr>}
        </tbody>
      ))}
    </table>
  );
}

/** What was found and prescribed, section by section. */
export function ClinicalDetails({ c }) {
  return (
    <>
      <Part title="Chief complaint">{c.complaint && <Text>{c.complaint}</Text>}</Part>
      <Part title="Medical history">{c.history && <Text>{c.history}</Text>}</Part>
      <Part title="Vitals">{c.vitals.length > 0 && <dl className="ps-vitals">{c.vitals.map((v) => <div key={v.label}><dt>{v.label}</dt><dd>{v.value}</dd></div>)}</dl>}</Part>
      <Part title="Assessment">{c.assessment.length > 0 && <dl className="ps-found">{c.assessment.map((x) => <div key={x.label}><dt>{x.label}</dt><dd>{x.value}</dd></div>)}</dl>}</Part>
      <Part title={c.diagnoses.length > 1 ? 'Diagnoses' : 'Diagnosis'}>{c.diagnoses.length > 0 && <Text>{c.diagnoses.join('\n')}</Text>}</Part>
      <Part title="Clinical notes">{c.notes && <Text>{c.notes}</Text>}</Part>
      <Part title="Lab tests">{c.labs.length > 0 && <LabTable labs={c.labs} />}</Part>
      <Part title="Prescription">{c.prescription.length > 0 && <RxTable items={c.prescription} plain />}</Part>
    </>
  );
}

export default function ConsultationSheet({ report: r, onDone }) {
  const { patient: p, letterhead: head } = r;
  return (
    <PrintSheet onDone={onDone}>
      <Letterhead head={head} title="Consultation report" mark={r.restricted && 'Restricted'} lines={[r.ref, printDay(r.date), r.signedOn ? `Signed ${printDay(r.signedOn)}` : 'Not signed yet']}
        who={[patientWho(p), doctorWho('Seen by', head), { label: 'Visit', name: r.service, lines: [`${printDay(r.date)}, ${r.time}`] }]}
        foot={[p.name, p.patientNo, r.ref].filter(Boolean).join(' · ')}>
        <PrintAllergies alerts={p.alerts} />
        <ClinicalDetails c={r} />
        <Part title="Referred to">
          {r.referrals.length > 0 && <dl className="ps-found">{r.referrals.map((x) => <div key={x.number}><dt>{x.number}{x.urgent && ' · Urgent'}</dt><dd><b>{[x.to, x.specialty, x.place].filter(Boolean).join(', ')}</b>{x.reason}</dd></div>)}</dl>}
        </Part>
        <Part title="Added after signing">{r.addenda.length > 0 && <Text>{r.addenda.map((d) => `${printDay(d.date)}, ${d.by}: ${d.text}`).join('\n')}</Text>}</Part>
      </Letterhead>
    </PrintSheet>
  );
}
