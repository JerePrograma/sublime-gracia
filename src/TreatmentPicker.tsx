import { useId, useRef, useState } from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';
import type { PublicTreatment } from './api';
import './treatment-picker.css';

type Props = {
  treatments: PublicTreatment[];
  selectedIds: number[];
  onChange: (ids: number[]) => void;
  maxSelections?: number;
  disabled?: boolean;
};

export default function TreatmentPicker({ treatments, selectedIds, onChange, maxSelections, disabled = false }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const selected = selectedIds.flatMap(selectedId => {
    const treatment = treatments.find(item => item.id === selectedId);
    return treatment ? [treatment] : [];
  });
  const count = selected.length;
  const hasLimit = maxSelections !== undefined && maxSelections < treatments.length;
  const limitReached = maxSelections !== undefined && count >= maxSelections;
  const unavailable = disabled || treatments.length === 0;
  const expanded = open && !unavailable;

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div className="treatment-picker" onKeyDown={event => {
      if (event.key === 'Escape' && expanded) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }}>
      <button
        type="button"
        ref={trigger}
        className="treatment-picker-trigger"
        onClick={() => setOpen(value => !value)}
        aria-expanded={expanded}
        aria-controls={id}
        disabled={unavailable}
      >
        <Sparkles size={17} aria-hidden="true" />
        <span>{count === 0 ? 'Elegí uno o más tratamientos' : `${count} ${count === 1 ? 'tratamiento seleccionado' : 'tratamientos seleccionados'}`}</span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      <div id={id} className="treatment-picker-options" hidden={!expanded}>
        <div
          className="treatment-picker-scroll"
          role="group"
          aria-label="Tratamientos disponibles"
          aria-describedby={hasLimit ? `${id}-count` : undefined}
        >
          {treatments.map(treatment => {
            const checked = selectedIds.includes(treatment.id);
            return (
              <label key={treatment.id} className="treatment-picker-option">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={limitReached && !checked}
                  onChange={() => onChange(checked
                    ? selectedIds.filter(value => value !== treatment.id)
                    : [...selectedIds, treatment.id])}
                />
                <span>{treatment.name}</span>
              </label>
            );
          })}
        </div>
        <div className="treatment-picker-toolbar">
          <div className="treatment-picker-status">
            <div id={`${id}-count`} role="status" className="treatment-picker-count">
              {hasLimit ? `${count} de ${maxSelections} seleccionados` : `${count} ${count === 1 ? 'seleccionado' : 'seleccionados'}`}
              {hasLimit && limitReached && <span>Máximo para este horario</span>}
            </div>
            {treatments.length > 4 && !(hasLimit && limitReached) && (
              <span>Deslizá para ver las {treatments.length} opciones</span>
            )}
          </div>
          <button type="button" className="treatment-picker-done" onClick={close}>Listo</button>
        </div>
      </div>
      {count > 0 && !expanded && (
        <ul className="treatment-picker-selection" aria-label="Tratamientos seleccionados">
          {selected.map(treatment => <li key={treatment.id}>{treatment.name}</li>)}
        </ul>
      )}
    </div>
  );
}
