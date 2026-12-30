// Small inline line-icon set (24×24, stroke = currentColor). Decorative: always aria-hidden.
const ICONS = {
  shield: <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z M9 12l2 2 4-4" />,
  log: <path d="M8 6h11 M8 12h11 M8 18h11 M4 6h.01 M4 12h.01 M4 18h.01" />,
  lock: <path d="M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 017 0v3" />,
  mail: <path d="M4 6h16v12H4z M4 7l8 6 8-6" />,
  eye: <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 9a3 3 0 100 6 3 3 0 000-6z" />,
  eyeOff: (
    <path d="M3 3l18 18 M10.6 5.1A10 10 0 0112 5c6.5 0 10 7 10 7a17 17 0 01-3.2 4.2 M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a9.8 9.8 0 005.4-1.6 M9.9 9.9a3 3 0 004.2 4.2" />
  ),
  alert: <path d="M12 9v4 M12 17h.01 M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />,
  info: <path d="M12 3a9 9 0 100 18 9 9 0 000-18z M12 11v5 M12 8h.01" />,
  arrow: <path d="M5 12h14 M13 6l6 6-6 6" />,
  arrowLeft: <path d="M19 12H5 M11 6l-6 6 6 6" />,
  key: <path d="M14.5 9.5a4 4 0 11-1.2-2.8 4 4 0 011.2 2.8z M13.3 12.3L21 20 M18 17l2-2 M16 15l2-2" />,
  phone: <path d="M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1z M11 18h2" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  copy: <path d="M9 9h10v10H9z M5 15V5h10" />,
  edit: <path d="M4 20h4L18.5 9.5a2.1 2.1 0 00-3-3L5 17v3z M13.5 8.5l3 3" />,
  download: <path d="M12 4v11 M7 10.5l5 5 5-5 M5 20h14" />,
  user: <path d="M12 12a4 4 0 100-8 4 4 0 000 8z M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />,
  grid: <path d="M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z" />,
  building: <path d="M4 21V5a1 1 0 011-1h9a1 1 0 011 1v16 M15 9h4a1 1 0 011 1v11 M3 21h18 M8 8h3 M8 12h3 M8 16h3" />,
  layers: <path d="M12 3l9 5-9 5-9-5 9-5z M3 13l9 5 9-5" />,
  activity: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  support: <path d="M12 3a9 9 0 100 18 9 9 0 000-18z M12 8a4 4 0 100 8 4 4 0 000-8z M5.6 5.6l3.6 3.6 M14.8 14.8l3.6 3.6 M18.4 5.6l-3.6 3.6 M9.2 14.8l-3.6 3.6" />,
  plus: <path d="M12 5v14 M5 12h14" />,
  menu: <path d="M4 7h16 M4 12h16 M4 17h16" />,
  close: <path d="M6 6l12 12 M18 6L6 18" />,
  logout: <path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3 M10 16l-4-4 4-4 M6 12h10" />,
  clock: <path d="M12 3a9 9 0 100 18 9 9 0 000-18z M12 7v5l3 2" />,
  card: <path d="M3 6h18v12H3z M3 10h18 M7 15h4" />,
  cash: <path d="M3 7h18v10H3z M12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z M6 10v4 M18 10v4" />,
  upi: <path d="M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1z M10 7h4v4h-4z M10 14h1 M13 14h1 M11 18h2" />,
  file: <path d="M14 3H7a1 1 0 00-1 1v16a1 1 0 001 1h10a1 1 0 001-1V7l-4-4z M14 3v4h4 M9 13h6 M9 17h4" />,
  screen: <path d="M4 4h16a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V5a1 1 0 011-1z M12 16v4 M8 20h8" />,
  bell: <path d="M6 16V11a6 6 0 0112 0v5l2 2H4l2-2z M10 21h4" />,
  chevron: <path d="M9 6l6 6-6 6" />,
  search: <path d="M11 4a7 7 0 100 14 7 7 0 000-14z M20 20l-4-4" />,
  pause: <path d="M12 3a9 9 0 100 18 9 9 0 000-18z M10 9v6 M14 9v6" />,
  upload: <path d="M12 16V4 M7 9l5-5 5 5 M5 20h14" />,
  image: <path d="M4 5h16v14H4z M4 16l5-5 4 4 3-3 4 4 M15.5 9a1.5 1.5 0 100-.01" />,
  globe: <path d="M12 3a9 9 0 100 18 9 9 0 000-18z M3 12h18 M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" />,
  receipt: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z M9 8h6 M9 12h6 M9 16h3" />,
  users: <path d="M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7z M2.5 20c1-3.5 3.6-5.5 6.5-5.5s5.5 2 6.5 5.5 M16 4.5a3.5 3.5 0 010 6.5 M18 14.8c1.7.8 2.9 2.6 3.5 5.2" />,
  mapPin: <path d="M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21z M12 7.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z" />,
  package: <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z M4 7.5l8 4.5 8-4.5 M12 12v9" />,
  send: <path d="M21 3L10 14 M21 3l-7 18-4-7-7-4 18-7z" />,
  transfer: <path d="M4 8h14 M14 4l4 4-4 4 M20 16H6 M10 12l-4 4 4 4" />,
  sliders: <path d="M4 6h10 M18 6h2 M4 12h4 M12 12h8 M4 18h12 M20 18h0 M16 4v4 M10 10v4 M18 16v4" />,
  sun: <path d="M12 8a4 4 0 100 8 4 4 0 000-8z M12 2.5v2 M12 19.5v2 M5.3 5.3l1.4 1.4 M17.3 17.3l1.4 1.4 M2.5 12h2 M19.5 12h2 M5.3 18.7l1.4-1.4 M17.3 6.7l1.4-1.4" />,
  sunrise: <path d="M12 3v4 M9.5 5.5L12 3l2.5 2.5 M4.9 10.9l1.4 1.4 M19.1 10.9l-1.4 1.4 M2.5 17h2 M19.5 17h2 M7.5 17a4.5 4.5 0 019 0 M3 20.5h18" />,
  moon: <path d="M20 14.2A8.2 8.2 0 019.8 4a8.2 8.2 0 1010.2 10.2z" />,
  calendar: <path d="M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4 M8 14h2 M14 14h2 M8 17h2" />,
  stethoscope: <path d="M6 3v5a4 4 0 008 0V3 M5 3h2 M13 3h2 M10 12v3a5 5 0 0010 0v-2 M20 9a2 2 0 100 4 2 2 0 000-4z" />,
  clipboard: <path d="M9 3.5h6v3H9z M9 5H6a1 1 0 00-1 1v14a1 1 0 001 1h12a1 1 0 001-1V6a1 1 0 00-1-1h-3 M9 12h6 M9 16h4" />,
  refund: <path d="M4 10h11a5 5 0 010 10H9 M8 6l-4 4 4 4" />,
  chart: <path d="M4 20h16 M7 16v-5 M12 16V6 M17 16v-8" />,
  badge: <path d="M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1z M12 8a2.5 2.5 0 100 5 2.5 2.5 0 000-5z M8 17c.8-1.8 2.2-2.7 4-2.7s3.2.9 4 2.7" />,
  message: <path d="M4 5h16v11H9l-5 4V5z M8 9h8 M8 12h5" />,
  // Two-tone icons: a soft fill under the line drawing, for the patient portal's larger tiles and headings.
  calendarCheck: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M4 10h16v9a2 2 0 01-2 2H6a2 2 0 01-2-2z" />
      <path d="M6 5h12a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2z M4 10h16 M8 3v4 M16 3v4 M9 15.5l2 2 4-4" />
    </>
  ),
  siren: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M7 18v-5a5 5 0 0110 0v5z" />
      <path d="M7 18v-5a5 5 0 0110 0v5 M5 18h14v3H5z M12 2v2 M4.6 5.6L6 7 M19.4 5.6L18 7 M2.5 12.5h2 M19.5 12.5h2 M10 13.5a2 2 0 012-2" />
    </>
  ),
  hospital: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M5 6a1 1 0 011-1h12a1 1 0 011 1v15H5z" />
      <path d="M5 21V6a1 1 0 011-1h12a1 1 0 011 1v15 M3 21h18 M12 8v5 M9.5 10.5h5 M10 21v-4h4v4" />
    </>
  ),
  clipboardCheck: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M5 6a1 1 0 011-1h12a1 1 0 011 1v14a1 1 0 01-1 1H6a1 1 0 01-1-1z" />
      <path d="M9 5H6a1 1 0 00-1 1v14a1 1 0 001 1h12a1 1 0 001-1V6a1 1 0 00-1-1h-3 M9 3.5h6v3H9z M9 14l2 2 4-4" />
    </>
  ),
  shieldCheck: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z" />
      <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z M9 12l2 2 4-4" />
    </>
  ),
  stack: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M12 3l9 5-9 5-9-5 9-5z M3 12.5l9 5 9-5 M3 17l9 5 9-5" />
    </>
  ),
  headset: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M4 13h3v6H5a1 1 0 01-1-1z M20 13h-3v6h2a1 1 0 001-1z" />
      <path d="M4 15v-3a8 8 0 0116 0v3 M4 13h3v6H5a1 1 0 01-1-1v-5z M20 13h-3v6h2a1 1 0 001-1v-5z M19 19c0 1.7-2 2.5-5 2.5" />
    </>
  ),
  shieldLock: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z" />
      <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z M9.5 11.5h5a.5.5 0 01.5.5v3.5a.5.5 0 01-.5.5h-5a.5.5 0 01-.5-.5V12a.5.5 0 01.5-.5z M10.5 11.5V10a1.5 1.5 0 013 0v1.5" />
    </>
  ),
  padlock: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M6 11h12a1 1 0 011 1v8a1 1 0 01-1 1H6a1 1 0 01-1-1v-8a1 1 0 011-1z" />
      <path d="M6 11h12a1 1 0 011 1v8a1 1 0 01-1 1H6a1 1 0 01-1-1v-8a1 1 0 011-1z M8 11V8a4 4 0 018 0v3 M12 15v2" />
    </>
  ),
  listChecks: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M3 4h6v6H3z M3 14h6v6H3z" />
      <path d="M3 4h6v6H3z M3 14h6v6H3z M4.5 7l1.2 1.2 2-2.4 M4.5 17l1.2 1.2 2-2.4 M12 6h9 M12 8.5h6 M12 16h9 M12 18.5h6" />
    </>
  ),
  supportAgent: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M5 21c1-3.5 3.8-5.5 7-5.5s6 2 7 5.5z" />
      <path d="M12 4.5a3.2 3.2 0 110 6.4 3.2 3.2 0 010-6.4z M5 21c1-3.5 3.8-5.5 7-5.5s6 2 7 5.5 M6.8 9V8a5.2 5.2 0 0110.4 0v1 M5.8 7.5h1.6v3H5.8z M16.6 7.5h1.6v3h-1.6z M17.4 10.5v.6a2.4 2.4 0 01-2.4 2.4h-1.5" />
    </>
  ),
  // A bill with a rupee sign, and a family of three: two-tone, for the sign-in page.
  billDuo: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z" />
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z M9.5 7.5h5 M9.5 10h5 M12.5 10c0 1.7-1.3 2.6-3 2.6l3.5 3.4" />
    </>
  ),
  familyDuo: (
    <>
      <path fill="currentColor" fillOpacity="0.2" stroke="none" d="M2.5 20c.8-3 3-4.8 5.5-4.8s4.7 1.8 5.5 4.8z M14.5 20c.5-2.2 2-3.4 3.6-3.4s3.1 1.2 3.4 3.4z" />
      <path d="M8 11.5a3 3 0 100-6 3 3 0 000 6z M2.5 20c.8-3 3-4.8 5.5-4.8s4.7 1.8 5.5 4.8 M18 14a2.3 2.3 0 100-4.6 2.3 2.3 0 000 4.6z M14.5 20c.5-2.2 2-3.4 3.6-3.4s3.1 1.2 3.4 3.4" />
    </>
  ),
  sparkle: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z" />,
};

export default function Icon({ name, size = 18, strokeWidth = 1.8 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}
