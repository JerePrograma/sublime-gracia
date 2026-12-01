import {
  CalendarDays, ChevronLeft, ChevronRight, LockKeyhole, LogOut, Minus,
  Package, Pencil, Plus, Search, Scissors, Trash2, Users, X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, ApiError, blockedThrough, changeDay, dateLabel, durationLabel, localToday } from './api';
import type { AdminData, Booking, Product, Slot, Treatment } from './api';
import TreatmentPicker from './TreatmentPicker';
import './admin.css';

const sections = [
  { id: 'agenda', label: 'Agenda', icon: CalendarDays },
  { id: 'clientas', label: 'Clientas', icon: Users },
  { id: 'stock', label: 'Stock', icon: Package },
  { id: 'tratamientos', label: 'Tratamientos', icon: Scissors },
] as const;

const statusLabels: Record<Booking['status'], string> = {
  booked: 'Reservado',
  completed: 'Atendido',
  cancelled: 'Cancelado',
  'no-show': 'No asistió',
};

const sessionPath = '/api/admin/session';
type Session = { authenticated: boolean };
type Section = (typeof sections)[number]['id'];
type Change = (path: string, options: { method: string; body?: unknown }, success?: string) => Promise<void>;
type Action = (path: string, options: { method: string; body?: unknown }, success?: string) => void;
type Notice = { kind: 'success' | 'error'; message: string };

function messageFrom(error: unknown) {
  return error instanceof Error ? error.message : 'Ocurrió un error. Volvé a intentar.';
}

function valueOf(form: FormData, key: string) {
  return String(form.get(key) ?? '').trim();
}

function Badge({ kind, children }: { kind: string; children: ReactNode }) {
  return <span className={`admin-badge admin-badge--${kind}`}>{children}</span>;
}

function Empty({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="admin-empty">
      <span className="admin-empty-icon" aria-hidden="true">{icon}</span>
      <strong>{title}</strong>
      <p>{text}</p>
    </div>
  );
}

function Dialog({ title, submitLabel, submitDisabled, close, save, remove, children }: {
  title: string;
  submitLabel: string;
  submitDisabled?: boolean;
  close: () => void;
  save: (form: FormData) => Promise<void>;
  remove?: { confirmation: string; action: () => Promise<void> };
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const viewport = window.visualViewport;
    function syncViewport() {
      if (!element || !viewport || viewport.scale !== 1) return;
      const offset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      element.style.setProperty('--sheet-viewport', `${viewport.height}px`);
      element.style.setProperty('--sheet-offset', `${offset}px`);
    }
    element.showModal();
    syncViewport();
    viewport?.addEventListener('resize', syncViewport);
    viewport?.addEventListener('scroll', syncViewport);
    return () => {
      element.close();
      viewport?.removeEventListener('resize', syncViewport);
      viewport?.removeEventListener('scroll', syncViewport);
    };
  }, []);

  async function run(action: () => Promise<void>) {
    setError('');
    setSaving(true);
    try {
      await action();
      close();
    } catch (failure) {
      setError(messageFrom(failure));
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || submitDisabled) return;
    const form = new FormData(event.currentTarget);
    void run(() => save(form));
  }

  return (
    <dialog
      className="admin-dialog"
      ref={dialog}
      aria-labelledby="admin-dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!saving) close(); }}
    >
      <form onSubmit={submit}>
        <div className="admin-dialog-heading">
          <h2 id="admin-dialog-title">{title}</h2>
          <button type="button" className="admin-icon-button" aria-label="Cerrar" onClick={close} disabled={saving}>
            <X size={20} />
          </button>
        </div>
        <div className="admin-dialog-body">
          {error && <p className="admin-notice admin-notice--error" role="alert">{error}</p>}
          <fieldset disabled={saving}>{children}</fieldset>
        </div>
        <div className="admin-dialog-actions">
          {remove && <button type="button" className="admin-button admin-button--quiet admin-remove" onClick={() => {
            if (window.confirm(remove.confirmation)) void run(remove.action);
          }} disabled={saving}><Trash2 size={15} /> Eliminar</button>}
          <button type="button" className="admin-button admin-button--quiet admin-dialog-back" onClick={close} disabled={saving}>Volver</button>
          <button className="admin-button admin-dialog-save" disabled={saving || submitDisabled}>{saving ? 'Guardando…' : submitLabel}</button>
        </div>
      </form>
    </dialog>
  );
}

function Login({ onLogin }: { onLogin: () => void }) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get('password');
    setError('');
    setLoading(true);
    try {
      await api('/api/admin/login', { method: 'POST', body: { password } });
      onLogin();
    } catch (failure) {
      setError(messageFrom(failure));
      setLoading(false);
    }
  }

  return (
    <div className="admin-login">
      <div className="admin-login-icon"><LockKeyhole size={25} aria-hidden="true" /></div>
      <h1>Panel del salón</h1>
      <p>Ingresá con tu contraseña para ver la agenda, tus clientas y el stock.</p>
      <form onSubmit={submit}>
        <label>Contraseña<input type="password" name="password" autoComplete="current-password" required /></label>
        {error && <p className="admin-notice admin-notice--error" role="alert">{error}</p>}
        <button className="admin-button" disabled={loading}>{loading ? 'Ingresando…' : 'Ingresar'}</button>
      </form>
    </div>
  );
}

const salonTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

const hours = Array.from({ length: 25 }, (_, hour) => hour);
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

function PublishHours({ date, today, now, close, change, showDate }: {
  date: string;
  today: string;
  now: string;
  close: () => void;
  change: Change;
  showDate: (date: string) => void;
}) {
  const nextHour = Number(now.slice(0, 2)) + 1;
  const earliestDate = nextHour === 24 ? changeDay(today, 1) : today;
  const [day, setDay] = useState(date < earliestDate ? earliestDate : date);
  const [from, setFrom] = useState(9);
  const [until, setUntil] = useState(18);
  const firstHour = day === today ? Math.min(nextHour, 23) : 0;
  const start = Math.max(from, firstHour);
  const end = Math.max(until, start + 1);

  async function publish() {
    await change('/api/admin/slots', {
      method: 'POST',
      body: { date: day, time: hourLabel(start), endTime: hourLabel(end) },
    }, 'Horarios publicados.');
    showDate(day);
  }

  return (
    <Dialog title="Publicar horarios" submitLabel="Publicar horarios" close={close} save={publish}>
      <label>Fecha<input type="date" min={earliestDate} value={day} required onChange={(event) => setDay(event.target.value)} /></label>
      <div className="admin-form-grid">
        <label>Desde
          <select value={start} onChange={(event) => setFrom(Number(event.target.value))}>
            {hours.slice(firstHour, 24).map((hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
          </select>
        </label>
        <label>Hasta
          <select value={end} onChange={(event) => setUntil(Number(event.target.value))}>
            {hours.slice(start + 1).map((hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
          </select>
        </label>
      </div>
      <p className="admin-form-copy">
        {end - start === 1
          ? `Se publicará un horario a las ${hourLabel(start)}.`
          : `Se publicará un horario cada hora, de ${hourLabel(start)} a ${hourLabel(end - 1)} inclusive.`}
      </p>
    </Dialog>
  );
}

function ManualBooking({ slot, treatments, close, change }: {
  slot: Slot;
  treatments: Treatment[];
  close: () => void;
  change: Change;
}) {
  const [treatmentIds, setTreatmentIds] = useState<number[]>([]);
  const selection = treatmentIds.filter((id) => treatments.some((treatment) => treatment.id === id));
  const maxSelections = Math.min(treatments.length, Math.floor(slot.availableMinutes / 60));
  const duration = selection.length * 60;

  async function book(form: FormData) {
    await change('/api/admin/bookings', {
      method: 'POST',
      body: { slotId: slot.id, treatmentIds: selection, name: valueOf(form, 'name'), phone: valueOf(form, 'phone') },
    }, 'Turno agendado.');
  }

  return (
    <Dialog
      title="Anotar turno"
      submitLabel="Guardar turno"
      submitDisabled={!duration || selection.length > maxSelections}
      close={close}
      save={book}
    >
      <p className="admin-form-copy">{dateLabel(slot.date, { weekday: 'long', day: 'numeric', month: 'long' })} a las {slot.time}.</p>
      {maxSelections > 0 ? (
        <>
          {maxSelections < treatments.length && (
            <p className="admin-form-copy">En este horario podés elegir hasta {maxSelections} {maxSelections === 1 ? 'tratamiento' : 'tratamientos'}.</p>
          )}
          <TreatmentPicker treatments={treatments} selectedIds={selection} onChange={setTreatmentIds} maxSelections={maxSelections} />
        </>
      ) : <p className="admin-notice admin-notice--error" role="alert">Este horario ya no está disponible.</p>}
      {duration > 0 && selection.length <= maxSelections && (
        <p className="admin-booking-summary" role="status">
          {durationLabel(duration)} en total · Bloqueado hasta las {blockedThrough(slot.time, duration)} inclusive
        </p>
      )}
      <label>Nombre y apellido<input name="name" autoComplete="name" minLength={2} maxLength={100} required /></label>
      <label>Teléfono<input name="phone" type="tel" autoComplete="tel" maxLength={30} required /></label>
    </Dialog>
  );
}

function Agenda({ data, date, setDate, change, act, busy }: {
  data: AdminData;
  date: string;
  setDate: (date: string) => void;
  change: Change;
  act: Action;
  busy: boolean;
}) {
  const [publish, setPublish] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const treatments = data.treatments.filter((treatment) => treatment.active);
  const bookings = data.bookings.filter((booking) => booking.date === date);
  const activeBookings = new Map(bookings.filter((booking) => booking.status !== 'cancelled').map((booking) => [booking.slotId, booking]));
  const cancelled = bookings.filter((booking) => booking.status === 'cancelled');
  const slots = data.slots.filter((slot) => slot.date === date).sort((left, right) => left.time.localeCompare(right.time));
  const nextDate = data.slots.filter((slot) => slot.date > date).map((slot) => slot.date).sort()[0];
  const today = localToday();
  const now = salonTime.format(new Date());

  function mark(booking: Booking, status: Exclude<Booking['status'], 'booked'>) {
    if (status === 'cancelled' && !window.confirm(`¿Cancelar el turno de ${booking.name}?`)) return;
    const message = {
      cancelled: 'Turno cancelado.',
      completed: 'Turno marcado como atendido.',
      'no-show': 'Se registró que la clienta no asistió.',
    }[status];
    act(`/api/admin/bookings/${booking.id}`, { method: 'PATCH', body: { status } }, message);
  }

  return (
    <section aria-labelledby="admin-section-title">
      <div className="admin-heading">
        <h1 id="admin-section-title">Agenda</h1>
        <button className="admin-button" onClick={() => setPublish(true)}><Plus size={19} aria-hidden="true" /> Publicar horarios</button>
      </div>
      <div className="admin-day-bar">
        <div className="admin-day-heading">
          <div>
            <div className="admin-day-name">{dateLabel(date, { weekday: 'long', day: 'numeric', month: 'long' })}</div>
            <span className="admin-day-count">{slots.length === 1 ? '1 horario' : `${slots.length} horarios`}</span>
          </div>
          <button className="admin-button admin-button--quiet" onClick={() => setDate(localToday())}>Hoy</button>
        </div>
        <div className="admin-day-controls">
          <button className="admin-icon-button" aria-label="Día anterior" onClick={() => setDate(changeDay(date, -1))}><ChevronLeft size={22} aria-hidden="true" /></button>
          <input type="date" aria-label="Fecha de la agenda" value={date} onChange={(event) => { if (event.target.value) setDate(event.target.value); }} />
          <button className="admin-icon-button" aria-label="Día siguiente" onClick={() => setDate(changeDay(date, 1))}><ChevronRight size={22} aria-hidden="true" /></button>
        </div>
      </div>
      {treatments.length === 0 && <p className="admin-notice">Cargá un tratamiento para empezar a tomar reservas.</p>}
      {slots.length === 0 ? (
        <>
          <Empty icon={<CalendarDays size={23} />} title="Todavía no hay horarios para este día" text="Publicá los horarios que tus clientas podrán reservar." />
          {nextDate && <button className="admin-button admin-button--outline admin-next-day" onClick={() => setDate(nextDate)}>Ver el próximo día con horarios</button>}
        </>
      ) : (
        <div className="admin-rows">
          {slots.map((slot) => {
            const booking = activeBookings.get(slot.id);
            const future = date > today || (date === today && slot.time > now);
            const canManage = !booking && !slot.blocked && future;
            const bookable = future && slot.availableMinutes >= 60;
            return (
              <article className="admin-row admin-slot-row" key={slot.id}>
                <div className="admin-slot-heading">
                  <time className="admin-time" dateTime={`${slot.date}T${slot.time}`}>{slot.time}</time>
                  {booking ? (
                    <Badge kind={booking.status}>{statusLabels[booking.status]}</Badge>
                  ) : slot.blocked ? (
                    <Badge kind="occupied">Ocupado por un turno</Badge>
                  ) : (
                    <Badge kind={bookable ? 'available' : 'past'}>
                      {!future ? 'Sin reserva' : bookable ? 'Disponible' : 'Sin tiempo suficiente'}
                    </Badge>
                  )}
                </div>
                {booking && (
                  <div className="admin-row-detail admin-appointment">
                    <strong>{booking.name}</strong>
                    <span>{booking.treatmentName} · {durationLabel(booking.duration)}</span>
                    <a className="admin-phone" href={`tel:${booking.phone}`}>{booking.phone}</a>
                    {booking.blockedThrough && <span>Bloqueado hasta las {booking.blockedThrough} inclusive</span>}
                  </div>
                )}
                {booking?.status === 'booked' && (
                  <div className={`admin-row-actions${future ? '' : ' admin-outcomes'}`}>
                    {!future && (
                      <>
                        <button className="admin-button admin-button--outline" disabled={busy} onClick={() => mark(booking, 'completed')}>Marcar atendido</button>
                        <button className="admin-button admin-button--quiet" disabled={busy} onClick={() => mark(booking, 'no-show')}>No asistió</button>
                      </>
                    )}
                    <button className="admin-button admin-button--quiet" disabled={busy} onClick={() => mark(booking, 'cancelled')}>Cancelar turno</button>
                  </div>
                )}
                {canManage && (
                  <div className="admin-row-actions">
                    {treatments.length > 0 && bookable && (
                      <button className="admin-button admin-button--outline" disabled={busy} onClick={() => setSelectedSlot(slot)}>Anotar turno</button>
                    )}
                    <button className="admin-button admin-button--quiet" disabled={busy} onClick={() => act(`/api/admin/slots/${slot.id}`, { method: 'DELETE' }, 'Horario retirado.')}>Retirar horario</button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      {cancelled.length > 0 && (
        <details className="admin-cancelled">
          <summary>Turnos cancelados ({cancelled.length})</summary>
          <ul>{cancelled.map((booking) => (
            <li key={booking.id}>{booking.time} · {booking.name} · {booking.treatmentName} · {durationLabel(booking.duration)}</li>
          ))}</ul>
        </details>
      )}
      {publish && (
        <PublishHours date={date} today={today} now={now} change={change} showDate={setDate} close={() => setPublish(false)} />
      )}
      {selectedSlot && (
        <ManualBooking
          slot={slots.find((slot) => slot.id === selectedSlot.id) ?? { ...selectedSlot, availableMinutes: 0 }}
          treatments={treatments}
          change={change}
          close={() => setSelectedSlot(null)}
        />
      )}
    </section>
  );
}

function searchText(value: string) {
  return value.toLocaleLowerCase('es-AR').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function Clients({ bookings }: { bookings: Booking[] }) {
  const [query, setQuery] = useState('');
  const [opened, setOpened] = useState<string | null>(null);
  const grouped = new Map<string, Booking[]>();
  const recent = [...bookings].sort((left, right) => `${right.date}${right.time}`.localeCompare(`${left.date}${left.time}`));
  for (const booking of recent) {
    const entries = grouped.get(booking.phone) ?? [];
    entries.push(booking);
    grouped.set(booking.phone, entries);
  }
  const term = searchText(query.trim());
  const digits = query.replace(/\D/g, '');
  const clients = [...grouped.entries()].filter(([phone, entries]) => (
    entries.some((entry) => searchText(entry.name).includes(term)) || digits.length > 0 && phone.replace(/\D/g, '').includes(digits)
  ));

  return (
    <section aria-labelledby="admin-section-title">
      <div className="admin-heading"><h1 id="admin-section-title">Clientas</h1></div>
      <label className="admin-search">
        <Search size={19} aria-hidden="true" />
        <input type="search" aria-label="Buscar por nombre o teléfono" placeholder="Buscar por nombre o teléfono" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {clients.length === 0 ? (
        <Empty icon={<Users size={24} />} title={bookings.length ? 'No encontramos clientas' : 'Todavía no hay clientas'} text={bookings.length ? 'Probá con otro nombre o número de teléfono.' : 'Los datos se guardan cuando se agenda un turno.'} />
      ) : (
        <div className="admin-rows">
          {clients.map(([phone, entries]) => (
            <article className="admin-client" key={phone}>
              <div className="admin-row admin-client-row">
                <div className="admin-client-icon" aria-hidden="true">{entries[0].name.trim().slice(0, 1).toUpperCase()}</div>
                <div className="admin-row-detail"><strong>{entries[0].name}</strong><span>{entries.length} {entries.length === 1 ? 'turno' : 'turnos'}</span><a className="admin-phone" href={`tel:${phone}`}>{phone}</a></div>
                <button className="admin-button admin-button--outline" aria-expanded={opened === phone} onClick={() => setOpened(opened === phone ? null : phone)}>
                  {opened === phone ? 'Cerrar historial' : 'Ver historial'}
                </button>
              </div>
              {opened === phone && (
                <ul className="admin-history">
                  {entries.map((booking) => (
                    <li key={booking.id}>
                      <span>{dateLabel(booking.date, { day: 'numeric', month: 'short', year: 'numeric' })} · {booking.time}</span>
                      <strong>{booking.treatmentName} · {durationLabel(booking.duration)}</strong>
                      <Badge kind={booking.status}>{statusLabels[booking.status]}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Stock({ products, change, act, busy }: { products: Product[]; change: Change; act: Action; busy: boolean }) {
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const product = editing === 'new' ? null : editing;
  const low = products.filter((item) => item.quantity <= item.minimum).length;
  const sorted = [...products].sort((left, right) => left.name.localeCompare(right.name, 'es-AR'));

  return (
    <section aria-labelledby="admin-section-title">
      <div className="admin-heading">
        <h1 id="admin-section-title">Stock</h1>
        <button className="admin-button" onClick={() => setEditing('new')}><Plus size={18} /> Agregar producto</button>
      </div>
      {low > 0 && <p className="admin-notice admin-notice--warning">{low === 1 ? 'Hay 1 producto para reponer.' : `Hay ${low} productos para reponer.`}</p>}
      {sorted.length === 0 ? (
        <Empty icon={<Package size={24} />} title="Todavía no hay productos" text="Agregá un producto y elegí la cantidad mínima para recibir la alerta acá." />
      ) : (
        <div className="admin-stock-grid">
          {sorted.map((item) => {
            const kind = item.quantity === 0 ? 'out' : item.quantity <= item.minimum ? 'low' : 'available';
            const scale = Math.max(item.minimum * 2, item.quantity, 1);
            const path = `/api/admin/products/${item.id}`;
            return (
              <article className="admin-stock-card" key={item.id}>
                <div className="admin-stock-heading"><h2>{item.name}</h2><Badge kind={kind}>{kind === 'out' ? 'Agotado' : kind === 'low' ? 'Reponer' : 'En stock'}</Badge></div>
                <div className="admin-stock-stepper">
                  <button className="admin-icon-button" aria-label={`Restar uno a ${item.name}`} disabled={busy || item.quantity === 0} onClick={() => act(path, { method: 'PATCH', body: { delta: -1 } })}><Minus size={23} aria-hidden="true" /></button>
                  <div className="admin-stock-quantity" aria-live="polite"><strong>{item.quantity}</strong><span>{item.unit}</span></div>
                  <button className="admin-icon-button admin-stock-add" aria-label={`Sumar uno a ${item.name}`} disabled={busy} onClick={() => act(path, { method: 'PATCH', body: { delta: 1 } })}><Plus size={23} aria-hidden="true" /></button>
                </div>
                <div className={`admin-meter admin-meter--${kind}`} aria-hidden="true">
                  <span style={{ width: `${item.quantity / scale * 100}%` }} />
                  <i style={{ left: `${item.minimum / scale * 100}%` }} />
                </div>
                <div className="admin-stock-minimum">Mínimo para reponer: {item.minimum} {item.unit}</div>
                <div className="admin-stock-actions">
                  <button className="admin-button admin-button--quiet" onClick={() => setEditing(item)}><Pencil size={16} aria-hidden="true" /> Editar producto</button>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {editing && (
        <Dialog title={product ? 'Editar producto' : 'Agregar producto'} submitLabel="Guardar producto" close={() => setEditing(null)} remove={product ? {
          confirmation: `¿Eliminar ${product.name} del stock?`,
          action: () => change(`/api/admin/products/${product.id}`, { method: 'DELETE' }, 'Producto eliminado.'),
        } : undefined} save={async (form) => {
          const body = { name: valueOf(form, 'name'), unit: valueOf(form, 'unit'), quantity: Number(form.get('quantity')), minimum: Number(form.get('minimum')) };
          await change(product ? `/api/admin/products/${product.id}` : '/api/admin/products', { method: product ? 'PATCH' : 'POST', body }, 'Producto guardado.');
        }}>
          <label>Nombre del producto<input name="name" required maxLength={100} defaultValue={product?.name} /></label>
          <label>Cómo se mide<input name="unit" defaultValue={product?.unit ?? 'unidades'} placeholder="unidades, frascos, ml…" maxLength={25} required /></label>
          <div className="admin-form-grid">
            <label>Cantidad actual<input name="quantity" type="number" min="0" max="1000000" defaultValue={product?.quantity ?? 0} required /></label>
            <label>Mínimo para reponer<input name="minimum" type="number" min="0" max="1000000" defaultValue={product?.minimum ?? 2} required /></label>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function Treatments({ treatments, change, act, busy }: { treatments: Treatment[]; change: Change; act: Action; busy: boolean }) {
  const [editing, setEditing] = useState<Treatment | 'new' | null>(null);
  const treatment = editing === 'new' ? null : editing;

  return (
    <section aria-labelledby="admin-section-title">
      <div className="admin-heading">
        <div><h1 id="admin-section-title">Tratamientos</h1><p>Elegí cuáles pueden reservar tus clientas. Cada tratamiento dura 1 h.</p></div>
        <button className="admin-button" onClick={() => setEditing('new')}><Plus size={18} /> Agregar tratamiento</button>
      </div>
      {treatments.length === 0 ? (
        <Empty icon={<Scissors size={23} />} title="Todavía no hay tratamientos" text="Cargá un servicio para que aparezca en la página de reservas." />
      ) : (
        <div className="admin-rows">
          {treatments.map((item) => (
            <article className="admin-row admin-treatment-row" key={item.id}>
              <div className="admin-client-icon" aria-hidden="true"><Scissors size={19} /></div>
              <div className="admin-row-detail">
                <div className="admin-row-title"><strong>{item.name}</strong><Badge kind={item.active ? 'available' : 'past'}>{item.active ? 'Visible' : 'Oculto'}</Badge></div>
              </div>
              <div className="admin-row-actions">
                <button className="admin-button admin-button--outline" onClick={() => setEditing(item)}>Editar</button>
                <button className="admin-button admin-button--quiet" disabled={busy} onClick={() => act(
                  `/api/admin/treatments/${item.id}`,
                  { method: 'PATCH', body: { name: item.name, active: !item.active } },
                  item.active ? 'Tratamiento oculto.' : 'Tratamiento visible.',
                )}>{item.active ? 'Ocultar' : 'Mostrar'}</button>
              </div>
            </article>
          ))}
        </div>
      )}
      {editing && (
        <Dialog title={treatment ? 'Editar tratamiento' : 'Agregar tratamiento'} submitLabel="Guardar tratamiento" close={() => setEditing(null)} save={async (form) => {
          const fields = { name: valueOf(form, 'name') };
          await change(treatment ? `/api/admin/treatments/${treatment.id}` : '/api/admin/treatments', {
            method: treatment ? 'PATCH' : 'POST',
            body: treatment ? { ...fields, active: treatment.active } : fields,
          }, 'Tratamiento guardado.');
        }}>
          <label>Nombre del tratamiento<input name="name" required minLength={2} maxLength={100} defaultValue={treatment?.name} /></label>
        </Dialog>
      )}
    </section>
  );
}

export default function Admin() {
  const [session, setSession] = useState<boolean | null>(null);
  const [data, setData] = useState<AdminData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [section, setSection] = useState<Section>('agenda');
  const [date, setDate] = useState(localToday);

  async function start() {
    setLoading(true);
    setNotice(null);
    try {
      const result = await api<Session>(sessionPath);
      setSession(result.authenticated);
      if (result.authenticated) setData(await api<AdminData>('/api/admin/data'));
    } catch (error) {
      setNotice({ kind: 'error', message: messageFrom(error) });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void start(); }, []);

  const panelReady = session === true && data !== null;
  useEffect(() => {
    if (!panelReady || busy) return;
    let active = true;
    async function refresh() {
      if (document.visibilityState !== 'visible') return;
      try {
        const latest = await api<AdminData>('/api/admin/data');
        if (active) setData(latest);
      } catch (error) {
        if (active && error instanceof ApiError && error.status === 401) {
          setData(null);
          setSession(false);
        }
      }
    }
    const timer = window.setInterval(() => { void refresh(); }, 30_000);
    function onFocus() { void refresh(); }
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [panelReady, busy]);

  const change: Change = async (path, options, success) => {
    setNotice(null);
    setBusy(true);
    try {
      await api(path, options);
      try {
        setData(await api<AdminData>('/api/admin/data'));
        if (success) setNotice({ kind: 'success', message: success });
      } catch {
        setNotice({ kind: 'error', message: 'Se guardó el cambio. No pudimos actualizar la vista. Volvé a cargar la página.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const act: Action = (path, options, success) => {
    void change(path, options, success).catch((error) => setNotice({ kind: 'error', message: messageFrom(error) }));
  };

  async function logout() {
    setBusy(true);
    try {
      await api('/api/admin/logout', { method: 'POST' });
      setData(null);
      setSession(false);
      setNotice(null);
      setSection('agenda');
    } catch (error) {
      setNotice({ kind: 'error', message: messageFrom(error) });
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div className="admin-shell"><p className="admin-loading" role="status">Cargando el panel…</p></div>;
  if (session === false) return <div className="admin-shell"><Login onLogin={() => { void start(); }} /></div>;
  if (!data) return (
    <div className="admin-shell">
      <div className="admin-empty">
        <strong>No pudimos abrir el panel</strong>
        <p role="alert">{notice?.message}</p>
        <button className="admin-button" onClick={() => { void start(); }}>Volver a intentar</button>
      </div>
    </div>
  );

  const lowStock = data.products.filter((product) => product.quantity <= product.minimum).length;
  return (
    <div className="admin-shell admin-shell--signed-in">
      <div className="admin-topbar">
        <nav className="admin-tabs" aria-label="Secciones del panel">
          {sections.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              aria-current={section === id ? 'page' : undefined}
              aria-label={id === 'stock' && lowStock > 0 ? `Stock, ${lowStock} para reponer` : undefined}
              onClick={() => { setSection(id); setNotice(null); window.scrollTo({ top: 0, behavior: 'instant' }); }}
            >
              <span className="admin-tab-icon">
                <Icon size={21} aria-hidden="true" />
                {id === 'stock' && lowStock > 0 && <span className="admin-tab-count" aria-hidden="true">{lowStock > 99 ? '99+' : lowStock}</span>}
              </span>
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <button className="admin-button admin-button--quiet admin-logout" onClick={() => { void logout(); }} disabled={busy}><LogOut size={17} /> Salir</button>
      </div>
      {notice && (
        <div className={`admin-notice admin-notice--${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.message}
          <button className="admin-icon-button" onClick={() => setNotice(null)} aria-label="Cerrar aviso"><X size={16} /></button>
        </div>
      )}
      {section === 'agenda' && <Agenda data={data} date={date} setDate={setDate} change={change} act={act} busy={busy} />}
      {section === 'clientas' && <Clients bookings={data.bookings} />}
      {section === 'stock' && <Stock products={data.products} change={change} act={act} busy={busy} />}
      {section === 'tratamientos' && <Treatments treatments={data.treatments} change={change} act={act} busy={busy} />}
    </div>
  );
}
