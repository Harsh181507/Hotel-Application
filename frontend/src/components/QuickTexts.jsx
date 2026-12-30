import { useId, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { hasLine, QUICK_TEXTS, toggleLine } from '../lib/quickTexts.js';

/** Dropdown of ready-made lines. Tap one to add it to the text box, tap again to take it out. */
export default function QuickTexts({ kind, value, onChange, maxLength, label = 'Choose from the list' }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const lines = QUICK_TEXTS[kind];
  if (!lines) return null;
  const picked = lines.filter((l) => hasLine(value, l)).length;

  return (
    <div className={`quick-texts ${open ? 'open' : ''}`}>
      <button type="button" className="quick-texts-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span>{label}</span>
        {picked > 0 && <span className="quick-texts-count">{picked} chosen</span>}
        <ChevronDown size={18} />
      </button>
      {open && (
        <div className="quick-texts-list" id={id} role="group" aria-label={label}>
          {lines.map((line) => {
            const on = hasLine(value, line);
            const next = toggleLine(value, line);
            return (
              <button key={line} type="button" role="checkbox" aria-checked={on} className={on ? 'on' : ''}
                disabled={!on && next.length > maxLength} onClick={() => onChange(next)}>
                <span className="tick">{on && <Check size={14} />}</span>
                {line}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
