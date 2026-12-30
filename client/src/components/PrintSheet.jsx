// A page to print (or save as PDF): a prescription, a letter. Only the sheet is printed, never the app around it. The
// sheet sits in the page's body, hidden, while `children` is asked for, and goes away when the print window closes.
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import '../styles/print-sheet.css';

/** Shows the browser's print window as soon as it is rendered; `onDone` is called once it closes. */
export default function PrintSheet({ onDone, children }) {
  const sheet = useRef(null);
  useEffect(() => {
    document.body.classList.add('printing-sheet');
    const off = () => onDone();
    window.addEventListener('afterprint', off);
    // After the sheet is painted and its logo has loaded, but never held up for long by a logo that doesn't.
    let gone = false;
    const loaded = Promise.all([...sheet.current.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
    const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
    Promise.all([wait(150), Promise.race([loaded, wait(3000)])]).then(() => { if (!gone) window.print(); });
    return () => {
      gone = true;
      window.removeEventListener('afterprint', off);
      document.body.classList.remove('printing-sheet');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return createPortal(<div className="print-sheet" ref={sheet}>{children}</div>, document.body);
}

/** "30 December 2026", from a date without a time. */
export const printDay = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' }) : '');
/** The patient, for `who`: number and gender, then age and date of birth, as far as they are known. */
export const patientWho = (p) => {
  const born = p.dateOfBirth && `${p.age != null ? 'born' : 'Born'} ${new Date(`${p.dateOfBirth}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`;
  return { label: 'Patient', name: p.name, lines: [[p.patientNo, p.gender].filter(Boolean).join(' · '), [p.age != null && `${p.age} year${p.age === 1 ? '' : 's'}`, born].filter(Boolean).join(', ')] };
};
export const doctorWho = (label, head) => ({ label, name: head.practitioner, lines: [head.qualifications, head.registrationNo && `Reg. no. ${head.registrationNo}`] });

/**
 * A prescription or a letter: the clinic at the top with the title and `lines` (number, date) beside it, who it is about
 * and for (`who`: { label, name, lines }), the content, and who signs. `mark` stands out under the title: "Urgent".
 * `foot` says whose it is at the end of every page, for one that can run over several.
 */
export function Letterhead({ head, title, mark, lines = [], who = [], foot, children }) {
  const contact = [head.phone, head.email].filter(Boolean).join(' · ');
  const sign = (
    <footer className="ps-sign">
      <span className="ps-line" />
      <strong>{head.practitioner}</strong>
      {head.qualifications && <span>{head.qualifications}</span>}
      {head.registrationNo && <span>Reg. no. {head.registrationNo}</span>}
    </footer>
  );
  return (
    <div className="es ps">
      <header className="es-head">
        {head.logo && <img src={head.logo} alt="" />}
        <div className="es-clinic">
          <strong>{head.clinic}</strong>
          {head.address && <span>{head.address}</span>}
          {contact && <span>{contact}</span>}
        </div>
        <div className="es-doc">
          <h1>{title}</h1>
          {lines.filter(Boolean).map((x) => <span key={x}>{x}</span>)}
          {mark && <b className="ps-mark">{mark}</b>}
        </div>
      </header>
      <div className="es-who">
        {who.filter((w) => w?.name).map((w) => <div key={w.label}><small>{w.label}</small><strong>{w.name}</strong>{w.lines.filter(Boolean).map((x) => <span key={x}>{x}</span>)}</div>)}
      </div>
      {foot ? <table className="ps-wrap"><tfoot><tr><td>{foot}</td></tr></tfoot><tbody><tr><td>{children}{sign}</td></tr></tbody></table> : <>{children}{sign}</>}
    </div>
  );
}

/** What the record says the patient reacts to (of its alerts: "Allergy: Penicillin"), where whoever reads the sheet can't miss it. */
export function PrintAllergies({ alerts = [] }) {
  const list = alerts.filter((x) => /^allerg/i.test(x));
  return <p className={`ps-allergy${list.length ? ' has' : ''}`}>{list.length ? <><b>Allergies:</b> {list.map((x) => x.replace(/^allerg\w*:?\s*/i, '')).join(', ')}</> : 'No allergies recorded'}</p>;
}

/** The medicines of a prescription, as a table to read at the pharmacy. `foot` is repeated on every page; `plain`: under a heading of its own. */
export function RxTable({ items, foot, plain = false }) {
  const some = (k) => items.some((r) => r[k]);
  // A column nobody filled in is left out.
  const cols = [['dose', 'Dose'], ['frequency', 'How often'], ['duration', 'For how long'], ['quantity', 'Quantity']].filter(([k]) => some(k));
  return (
    <>
      {!plain && <p className="ps-rx" aria-hidden="true">Rx</p>}
      <table className="ps-meds">
        <thead><tr><th>#</th><th>Medicine</th>{cols.map(([k, label]) => <th key={k}>{label}</th>)}</tr></thead>
        {foot && <tfoot><tr><td colSpan={cols.length + 2}>{foot}</td></tr></tfoot>}
        <tbody>
          {items.map((r, i) => (
            // eslint-disable-next-line react/no-array-index-key
            <tr key={i}>
              <td>{i + 1}</td>
              <td><strong>{r.medicine}</strong>{(r.route || r.instructions) && <span>{[r.route, r.instructions].filter(Boolean).join(' · ')}</span>}</td>
              {cols.map(([k]) => <td key={k}>{r[k] || '—'}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
