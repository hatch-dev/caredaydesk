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

/** The clinic's letterhead, what is on the sheet, and who signs it. */
export function Letterhead({ head, title, facts = [], children }) {
  return (
    <>
      <header className="ps-head">
        {head.logo && <img src={head.logo} alt="" />}
        <div>
          <strong>{head.clinic}</strong>
          <span>{head.address}</span>
          <span>{[head.phone, head.email].filter(Boolean).join(' · ')}</span>
        </div>
      </header>
      <h1>{title}</h1>
      <dl className="ps-facts">
        {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {children}
      <footer className="ps-sign">
        <span className="ps-line" />
        <strong>{head.practitioner}</strong>
        {head.qualifications && <span>{head.qualifications}</span>}
        {head.registrationNo && <span>Reg. no. {head.registrationNo}</span>}
      </footer>
    </>
  );
}

/** The medicines of a prescription, as a table to read at the pharmacy. */
export function RxTable({ items }) {
  // How it is taken and how much to give: only when someone wrote it.
  const extra = [['route', 'How to take'], ['quantity', 'Quantity']].filter(([k]) => items.some((r) => r[k]));
  return (
    <table>
      <thead><tr><th>#</th><th>Medicine</th><th>Dose</th><th>How often</th><th>For how long</th>{extra.map(([k, label]) => <th key={k}>{label}</th>)}<th>Instructions</th></tr></thead>
      <tbody>
        {items.map((r, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <tr key={i}><td>{i + 1}</td><td><strong>{r.medicine}</strong></td><td>{r.dose}</td><td>{r.frequency}</td><td>{r.duration}</td>{extra.map(([k]) => <td key={k}>{r[k]}</td>)}<td>{r.instructions}</td></tr>
        ))}
      </tbody>
    </table>
  );
}
