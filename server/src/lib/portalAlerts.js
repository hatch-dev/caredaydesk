// What a patient told the clinic in the portal ("Allergies", "Current medicines or conditions") as alert labels.
// The portal saves each answer as free text: one item per comma, semicolon or line.
export const itemsOf = (text) => String(text ?? '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);

/** Adds "Allergy: X" / "Condition: X" for each portal answer not already in `labels`; returns the new list. */
export function withPortalAlerts(labels, { allergies, conditions }) {
  const out = [...labels];
  const seen = new Set(out.map((l) => l.replace(/^[^:]+:\s*/, '').toLowerCase()));
  for (const [label, text] of [['Allergy', allergies], ['Condition', conditions]]) {
    for (const t of itemsOf(text)) {
      if (seen.has(t.toLowerCase())) continue;
      seen.add(t.toLowerCase());
      out.push(`${label}: ${t}`);
    }
  }
  return out;
}
