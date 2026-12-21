// The one layout every CareDayDesk email uses. An email is described once (heading, paragraphs, button, details...)
// and rendered twice: HTML for mail apps and plain text for the text part (and the dev outbox the tests read).
//
// The HTML follows email-client rules, not web rules: tables for layout, inline styles only, no web fonts, a hidden
// preheader for the inbox preview line, and one image: the logo as a PNG served by the app (client/public), since mail
// apps don't show SVG. Its alt text reads "CareDayDesk" where images are blocked.
import { config } from '../config.js';
import { escapeHtml as esc } from './http.js';

export const emailLogoUrl = () => `${config.adminAppUrl}/email-logo.png`;

const C = {
  page: '#f3f4f7',
  card: '#ffffff',
  border: '#e3e5e9',
  text: '#1b1f27',
  muted: '#5f6673',
  soft: '#8a909b',
  brand: '#2f5be7',
  brandDark: '#1d3fa8',
  panel: '#f6f7f9',
  warn: '#b5650f',
  warnSoft: '#fdf3e4',
};
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

/**
 * @param {object} e
 * @param {string} e.subject     shown in the browser tab of the HTML and nowhere else
 * @param {string} e.preheader   the inbox preview line (hidden in the body)
 * @param {'brand'|'warn'} [e.tone] colour of the top bar and heading accent
 * @param {string} e.heading
 * @param {string} [e.greeting]  e.g. "Hi Dr. Ananya Rao,"
 * @param {string[]} [e.paragraphs]
 * @param {{label: string, url: string}} [e.button]
 * @param {[string, string, string?][]} [e.details]  rows of [label, value, optional link]
 * @param {{title: string, items: string[]}} [e.steps]  a short numbered list
 * @param {string} [e.note]      small print under the content (e.g. "If you didn't ask for this...")
 * @param {string} [e.footer]    why the recipient got this email
 * @returns {{ html: string, text: string }}
 */
export function renderEmail(e) {
  return { html: renderHtml(e), text: renderText(e) };
}

function renderHtml({ subject, preheader, tone = 'brand', heading, greeting, paragraphs = [], button, details = [], steps, note, footer }) {
  const accent = tone === 'warn' ? C.warn : C.brand;
  const p = (text, extra = '') => `<p style="margin:0 0 16px;font-size:15px;line-height:24px;color:${C.text};${extra}">${esc(text)}</p>`;

  const buttonHtml = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px">
        <tr><td align="center" bgcolor="${accent}" style="border-radius:10px;background:${accent}">
          <a href="${esc(button.url)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:15px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:10px">${esc(button.label)}</a>
        </td></tr>
      </table>`
    : '';

  const detailsHtml = details.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;background:${C.panel};border:1px solid ${C.border};border-radius:12px">
        ${details
          .map(
            ([label, value, href], i) => `<tr>
          <td class="cdd-label" style="padding:12px 16px;${i ? `border-top:1px solid ${C.border};` : ''}font-size:13px;line-height:20px;color:${C.muted};width:38%;vertical-align:top">${esc(label)}</td>
          <td style="padding:12px 16px;${i ? `border-top:1px solid ${C.border};` : ''}font-size:14px;line-height:20px;color:${C.text};font-weight:600;vertical-align:top;word-break:break-word">${
            href ? `<a href="${esc(href)}" target="_blank" style="color:${C.brandDark};text-decoration:none">${esc(value)}</a>` : esc(value)
          }</td>
        </tr>`,
          )
          .join('')}
      </table>`
    : '';

  const stepsHtml = steps
    ? `<p style="margin:0 0 12px;font-size:13px;line-height:20px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:${C.muted}">${esc(steps.title)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px">
        ${steps.items
          .map(
            (item, i) => `<tr>
          <td style="padding:0 12px 10px 0;vertical-align:top">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td align="center" width="24" height="24" style="width:24px;height:24px;border-radius:12px;background:#eaf0ff;color:${C.brand};font-size:12px;font-weight:700;line-height:24px">${i + 1}</td>
            </tr></table>
          </td>
          <td style="padding:2px 0 10px;font-size:14px;line-height:20px;color:${C.text};vertical-align:top">${esc(item)}</td>
        </tr>`,
          )
          .join('')}
      </table>`
    : '';

  const fallbackHtml = button
    ? `<p style="margin:0 0 6px;font-size:13px;line-height:20px;color:${C.muted}">Button not working? Copy this link into your browser:</p>
      <p style="margin:0 0 24px;font-size:13px;line-height:20px;word-break:break-all"><a href="${esc(button.url)}" target="_blank" style="color:${C.brandDark}">${esc(button.url)}</a></p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<style>@media only screen and (max-width:480px){.cdd-pad{padding:28px 20px 8px !important}.cdd-outer{padding:20px 10px !important}.cdd-label{width:34% !important;padding-right:8px !important}}</style>
<title>${esc(subject ?? heading)}</title>
</head>
<body style="margin:0;padding:0;background:${C.page};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader ?? '')}&#8204;&nbsp;&#8204;&nbsp;&#8204;&nbsp;&#8204;&nbsp;&#8204;&nbsp;&#8204;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background:${C.page}">
  <tr><td class="cdd-outer" align="center" style="padding:32px 16px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;font-family:${FONT}">
      <tr><td style="padding:0 4px 20px">
        <img src="${esc(emailLogoUrl())}" width="178" height="30" alt="CareDayDesk" style="display:block;width:178px;height:30px;border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:19px;font-weight:700;line-height:30px;color:#0B2545">
      </td></tr>
      <tr><td bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.border};border-radius:16px;overflow:hidden">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr><td height="4" bgcolor="${accent}" style="height:4px;line-height:4px;font-size:0;background:${accent}">&nbsp;</td></tr>
          <tr><td class="cdd-pad" style="padding:36px 40px 16px;font-family:${FONT}">
            <h1 style="margin:0 0 20px;font-size:24px;line-height:32px;font-weight:700;color:${C.text}">${esc(heading)}</h1>
            ${greeting ? p(greeting) : ''}
            ${paragraphs.map((t) => p(t)).join('\n            ')}
            ${buttonHtml}
            ${detailsHtml}
            ${stepsHtml}
            ${fallbackHtml}
            ${note ? `<p style="margin:0 0 24px;padding-top:20px;border-top:1px solid ${C.border};font-size:13px;line-height:20px;color:${C.muted}">${esc(note)}</p>` : ''}
          </td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:24px 8px 0;font-family:${FONT};font-size:12px;line-height:18px;color:${C.soft};text-align:center">
        ${footer ? `${esc(footer)}<br>` : ''}CareDayDesk &middot; Clinic management platform
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function renderText({ heading, greeting, paragraphs = [], button, details = [], steps, note, footer }) {
  const out = [heading, '='.repeat(Math.min(heading.length, 60)), ''];
  if (greeting) out.push(greeting, '');
  for (const t of paragraphs) out.push(t, '');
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
  if (footer) out.push(footer);
  out.push('-- CareDayDesk');
  return out.join('\n');
}
