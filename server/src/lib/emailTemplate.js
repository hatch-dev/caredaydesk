// The one layout every CareDayDesk email uses. An email is described once (heading, paragraphs, button, details...)
// and rendered twice: HTML for mail apps and plain text for the text part (and the dev outbox the tests read).
//
// The HTML follows email-client rules, not web rules: tables for layout, inline styles only, a hidden preheader for the
// inbox preview line, and one image: the logo as a PNG served by the app (client/public), since mail apps don't show
// SVG. Its alt text reads "CareDayDesk" where images are blocked. Poppins is asked for first, as in the app; mail apps
// that don't load web fonts fall back to the system font.
import { config } from '../config.js';
import { escapeHtml as esc } from './http.js';

export const emailLogoUrl = () => `${config.adminAppUrl}/email-logo.png`;

// The app's colours: teal actions, navy text, soft blue-grey page.
const C = {
  page: '#eef2f7',
  card: '#ffffff',
  border: '#e2e7ee',
  text: '#0b2545',
  body: '#33415c',
  muted: '#5f6b80',
  soft: '#8a94a6',
  brand: '#0f7b6f',
  brandDark: '#0b5e57',
  brandSoft: '#e3f6f2',
  link: '#2563eb',
  panel: '#f6f8fc',
  warn: '#b45309',
  warnSoft: '#fff4e0',
  danger: '#be123c',
  dangerSoft: '#ffe9ee',
};
const FONT = "Poppins, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const TONES = {
  brand: { accent: C.brand, soft: C.brandSoft },
  warn: { accent: C.warn, soft: C.warnSoft },
  danger: { accent: C.danger, soft: C.dangerSoft },
};

/**
 * @param {object} e
 * @param {string} e.subject     shown in the browser tab of the HTML and nowhere else
 * @param {string} e.preheader   the inbox preview line (hidden in the body)
 * @param {'brand'|'warn'|'danger'} [e.tone] colour of the top bar, the label above the heading and the button
 * @param {string} [e.eyebrow]   small label above the heading, e.g. the clinic's name
 * @param {string} e.heading
 * @param {string} [e.greeting]  e.g. "Hi Dr. Ananya Rao,"
 * @param {string[]} [e.paragraphs]  links in them become clickable
 * @param {{label: string, value: string}} [e.highlight]  one value to copy, in a large box (e.g. a temporary password)
 * @param {{label: string, url: string}} [e.button]
 * @param {[string, string, string?][]} [e.details]  rows of [label, value, optional link]
 * @param {{title: string, items: string[]}} [e.steps]  a short numbered list
 * @param {string} [e.note]      small print under the content (e.g. "If you didn't ask for this...")
 * @param {string} [e.footer]    why the recipient got this email
 * @param {string} [e.sender]    who it's from, under the card (e.g. "Smile Dental Care · +91 80 4123 4510")
 * @param {string} [e.text]      the plain-text part to send instead of the generated one (a clinic's own wording)
 * @returns {{ html: string, text: string }}
 */
export function renderEmail(e) {
  return { html: renderHtml(e), text: e.text ?? renderText(e) };
}

/** Escapes text and makes its web links clickable. */
function linked(text) {
  return esc(text).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (url) => `<a href="${url}" target="_blank" style="color:${C.link};text-decoration:underline;word-break:break-word">${url.replace(/^https?:\/\//, '')}</a>`);
}

function renderHtml({ subject, preheader, tone = 'brand', eyebrow, heading, greeting, paragraphs = [], highlight, button, details = [], steps, note, footer, sender }) {
  const { accent, soft } = TONES[tone] ?? TONES.brand;
  const p = (text) => `<p style="margin:0 0 16px;font-size:15px;line-height:25px;color:${C.body}">${linked(text)}</p>`;

  const highlightHtml = highlight
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 24px">
        <tr><td align="center" bgcolor="${soft}" style="padding:18px 16px;background:${soft};border:1px dashed ${accent};border-radius:12px">
          <p style="margin:0 0 6px;font-size:12px;line-height:16px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:${C.muted}">${esc(highlight.label)}</p>
          <p style="margin:0;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:24px;line-height:32px;font-weight:700;letter-spacing:0.12em;color:${C.text}">${esc(highlight.value)}</p>
        </td></tr>
      </table>`
    : '';

  const buttonHtml = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="cdd-btn" style="margin:8px 0 26px">
        <tr><td align="center" bgcolor="${accent}" style="border-radius:12px;background:${accent}">
          <a href="${esc(button.url)}" target="_blank" style="display:inline-block;padding:15px 32px;font-family:${FONT};font-size:15px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:12px">${esc(button.label)}&nbsp;&rarr;</a>
        </td></tr>
      </table>`
    : '';

  const detailsHtml = details.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;background:${C.panel};border:1px solid ${C.border};border-radius:14px">
        ${details
          .map(
            ([label, value, href], i) => `<tr>
          <td class="cdd-label" style="padding:13px 18px;${i ? `border-top:1px solid ${C.border};` : ''}font-size:12px;line-height:20px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${C.muted};width:36%;vertical-align:top">${esc(label)}</td>
          <td style="padding:13px 18px;${i ? `border-top:1px solid ${C.border};` : ''}font-size:14px;line-height:20px;color:${C.text};font-weight:600;vertical-align:top;word-break:break-word">${
            href ? `<a href="${esc(href)}" target="_blank" style="color:${C.link};text-decoration:none">${esc(value)}</a>` : esc(value)
          }</td>
        </tr>`,
          )
          .join('')}
      </table>`
    : '';

  const stepsHtml = steps
    ? `<p style="margin:0 0 12px;font-size:12px;line-height:20px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${accent}">${esc(steps.title)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px">
        ${steps.items
          .map(
            (item, i) => `<tr>
          <td style="padding:0 12px 12px 0;vertical-align:top">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td align="center" width="26" height="26" bgcolor="${soft}" style="width:26px;height:26px;border-radius:13px;background:${soft};color:${accent};font-size:12px;font-weight:700;line-height:26px">${i + 1}</td>
            </tr></table>
          </td>
          <td style="padding:3px 0 12px;font-size:14px;line-height:21px;color:${C.body};vertical-align:top">${linked(item)}</td>
        </tr>`,
          )
          .join('')}
      </table>`
    : '';

  const fallbackHtml = button
    ? `<p style="margin:0 0 4px;font-size:12px;line-height:18px;color:${C.muted}">Button not working? Copy this link into your browser:</p>
      <p style="margin:0 0 24px;font-size:12px;line-height:18px;word-break:break-all"><a href="${esc(button.url)}" target="_blank" style="color:${C.link}">${esc(button.url)}</a></p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700&display=swap" rel="stylesheet">
<style>@media only screen and (max-width:480px){.cdd-pad{padding:28px 22px 8px !important}.cdd-head{padding:20px 22px !important}.cdd-outer{padding:16px 8px !important}.cdd-label{width:38% !important;padding-right:8px !important}.cdd-h1{font-size:22px !important;line-height:30px !important}.cdd-btn{width:100% !important}.cdd-btn a{display:block !important}}</style>
<title>${esc(subject ?? heading)}</title>
</head>
<body style="margin:0;padding:0;background:${C.page};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader ?? '')}&#8204;&nbsp;&#8204;&nbsp;&#8204;&nbsp;&#8204;&nbsp;&#8204;&nbsp;&#8204;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background:${C.page}">
  <tr><td class="cdd-outer" align="center" style="padding:36px 16px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;font-family:${FONT}">
      <tr><td bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.border};border-radius:18px;overflow:hidden">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr><td height="5" bgcolor="${accent}" style="height:5px;line-height:5px;font-size:0;background:${accent}">&nbsp;</td></tr>
          <tr><td class="cdd-head" style="padding:22px 40px;border-bottom:1px solid ${C.border}">
            <img src="${esc(emailLogoUrl())}" width="160" height="27" alt="CareDayDesk" style="display:block;width:160px;height:27px;border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:18px;font-weight:700;line-height:27px;color:${C.text}">
          </td></tr>
          <tr><td class="cdd-pad" style="padding:34px 40px 12px;font-family:${FONT}">
            ${eyebrow ? `<p style="margin:0 0 8px;font-size:12px;line-height:16px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:${accent}">${esc(eyebrow)}</p>` : ''}
            <h1 class="cdd-h1" style="margin:0 0 20px;font-size:25px;line-height:33px;font-weight:700;color:${C.text}">${esc(heading)}</h1>
            ${greeting ? p(greeting) : ''}
            ${paragraphs.map((t) => p(t)).join('\n            ')}
            ${highlightHtml}
            ${buttonHtml}
            ${detailsHtml}
            ${stepsHtml}
            ${fallbackHtml}
            ${note ? `<p style="margin:0 0 24px;padding:14px 16px;background:${C.panel};border-radius:10px;font-size:13px;line-height:20px;color:${C.muted}">${linked(note)}</p>` : ''}
          </td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:22px 12px 0;font-family:${FONT};font-size:12px;line-height:19px;color:${C.soft};text-align:center">
        ${sender ? `<span style="color:${C.muted};font-weight:600">${esc(sender)}</span><br>` : ''}${footer ? `${esc(footer)}<br>` : ''}Sent with CareDayDesk
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function renderText({ eyebrow, heading, greeting, paragraphs = [], highlight, button, details = [], steps, note, footer, sender }) {
  const out = [];
  if (eyebrow) out.push(eyebrow);
  out.push(heading, '='.repeat(Math.min(heading.length, 60)), '');
  if (greeting) out.push(greeting, '');
  for (const t of paragraphs) out.push(t, '');
  if (highlight) out.push(`${highlight.label}: ${highlight.value}`, '');
  if (button) out.push(`${button.label}:`, button.url, '');
  if (details.length) {
    for (const [label, value, href] of details) out.push(`${label}: ${value}${href && href !== value && !href.endsWith(value) ? ` (${href})` : ''}`);
    out.push('');
  }
  if (steps) {
    out.push(steps.title);
    steps.items.forEach((item, i) => out.push(`${i + 1}. ${item}`));
    out.push('');
  }
  if (note) out.push(note, '');
  if (sender) out.push(sender);
  if (footer) out.push(footer);
  out.push('-- CareDayDesk');
  return out.join('\n');
}
