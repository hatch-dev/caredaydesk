// Free-text chips over a comma-separated value ("Penicillin, Latex"): type one and press Enter (or a comma) to add it,
// × or Backspace to remove. Text left typed in the box becomes a chip when the box loses focus, so nothing typed is
// lost on save. The value stays a comma-separated string, as the forms and the API keep it.
import MultiPick from './MultiPick.jsx';

/** "Penicillin, latex;; Penicillin" → ["Penicillin", "latex"]: trimmed, blanks and repeats dropped. */
export function splitTags(text) {
  const seen = new Set();
  return (text ?? '').split(/[,;\n]/).map((t) => t.trim()).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
}

export default function TagInput({ id, value, onChange, placeholder = 'Type and press Enter', maxLength = Infinity, itemMaxLength = 80, max = 20, invalid = false, describedBy }) {
  const change = (list) => {
    const text = list.join(', ');
    if (text.length <= maxLength) onChange(text);
  };
  return (
    <MultiPick
      id={id} values={splitTags(value)} onChange={change} groups={[]} placeholder={placeholder}
      max={max} maxLength={itemMaxLength} invalid={invalid} describedBy={describedBy} addOnBlur
    />
  );
}
