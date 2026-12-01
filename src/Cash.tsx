import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Wallet } from 'lucide-react';
import Dialog from './AdminDialog';
import { api, changeDay, dateLabel, formatMoney, localToday, parseMoney } from './api';
import type { Booking, CashDay, CashEntry } from './api';
import './cash.css';

type Change = (path: string, options: { method: string; body?: unknown }, success?: string) => Promise<void>;

function enteredAmount(form: FormData, limit: number, allowFree: boolean) {
  const amount = parseMoney(String(form.get('amount') ?? ''));
  if (amount === null || amount < (allowFree ? 0 : 1) || amount > limit) {
    const minimum = allowFree ? 'cero' : formatMoney(1);
    throw new Error(`Ingresá un importe entre ${minimum} y ${formatMoney(limit)}, con hasta dos decimales.`);
  }
  return amount;
}

function CashForm({ booking, change, close, saved }: {
  booking?: Booking;
  change: Change;
  close: () => void;
  saved?: () => void;
}) {
  const [requestId] = useState(() => crypto.randomUUID());
  const suggested = booking?.bookedPriceCents;

  async function save(form: FormData) {
    const amountCents = enteredAmount(form, booking ? 24 * 99_999_999_999 : 99_999_999_999, suggested === 0);
    if (booking) {
      await change(`/api/admin/bookings/${booking.id}/payment`, {
        method: 'POST', body: { amountCents, requestId },
      }, amountCents === 0 ? 'Turno saldado sin cargo.' : 'Cobro registrado.');
    } else {
      const description = String(form.get('description') ?? '').trim().replace(/\s+/g, ' ');
      if (!description || description.length > 140) throw new Error('Ingresá un concepto de hasta 140 caracteres.');
      await change('/api/admin/cash/expenses', {
        method: 'POST', body: { amountCents, description, requestId },
      }, 'Gasto registrado.');
    }
    saved?.();
  }

  return (
    <Dialog title={booking ? 'Cobrar turno' : 'Registrar gasto'} submitLabel={booking ? 'Registrar cobro' : 'Registrar gasto'} save={save} close={close}>
      {booking && <div className="cash-booking">
        <strong>{booking.name}</strong>
        <span>{booking.treatmentName}</span>
        <span>{dateLabel(booking.date, { day: 'numeric', month: 'long', year: 'numeric' })} · {booking.time}</span>
      </div>}
      {!booking && <label>Concepto<input name="description" required maxLength={140} placeholder="Ej. Compra de esmaltes" /></label>}
      <label>{booking ? 'Importe cobrado (ARS)' : 'Importe del gasto (ARS)'}
        <input name="amount" type="text" inputMode="decimal" required autoComplete="off" placeholder="0,00"
          defaultValue={suggested != null ? (suggested / 100).toFixed(2).replace('.', ',') : ''} />
      </label>
      <p className="admin-form-copy">
        {booking && suggested == null && 'El turno se reservó sin precio. '}
        {suggested === 0 && 'Podés saldar este turno sin cargo con importe cero. '}
        Se registra en la caja de hoy, {dateLabel(localToday(), { day: 'numeric', month: 'long' })}.
      </p>
    </Dialog>
  );
}

export function ChargeBooking({ booking, change, disabled, saved }: {
  booking: Booking; change: Change; disabled: boolean; saved?: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (booking.status !== 'completed') return null;
  if (booking.paidCents != null) {
    return <span className="admin-badge admin-badge--completed">{booking.paidCents === 0 ? 'Sin cargo' : 'Cobrado · ' + formatMoney(booking.paidCents)}</span>;
  }
  return <>
    <button type="button" className="admin-button admin-button--outline" disabled={disabled} onClick={() => setOpen(true)}>Cobrar</button>
    {open && <CashForm booking={booking} change={change} close={() => setOpen(false)} saved={saved} />}
  </>;
}

function Movement({ entry, busy, reverse }: { entry: CashEntry; busy: boolean; reverse: () => void }) {
  const reversal = entry.reversesId !== null;
  const payment = entry.kind === 'income';
  const incoming = reversal ? !payment : payment;
  const category = payment ? 'Cobro' : 'Gasto';
  return <li className="admin-row cash-row">
    <div className="admin-row-detail">
      <span>{entry.time} · {reversal ? 'Anulación de ' + category.toLowerCase() : category}{entry.reversed && ' · Anulado'}</span>
      <strong>{entry.description}</strong>
    </div>
    <strong className={incoming ? 'cash-amount cash-in' : 'cash-amount cash-out'}>{entry.amountCents === 0 ? 'Sin cargo' : (incoming ? '+' : '−') + formatMoney(entry.amountCents)}</strong>
    {!reversal && !entry.reversed && <button type="button" className="admin-button admin-button--quiet cash-void" disabled={busy}
      aria-label={`Anular ${category.toLowerCase()} de ${formatMoney(entry.amountCents)}: ${entry.description}`} onClick={reverse}>Anular</button>}
  </li>;
}

export default function Cash({ bookings, busy, change }: { bookings: Booking[]; busy: boolean; change: Change }) {
  const [date, setDate] = useState(localToday);
  const [report, setReport] = useState<CashDay | null>(null);
  const [failure, setFailure] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [expense, setExpense] = useState(false);
  const [toReverse, setToReverse] = useState<CashEntry | null>(null);
  const today = localToday();
  const dayReport = report?.date === date ? report : null;
  const pending = bookings.filter(booking => booking.status === 'completed' && booking.paidCents == null)
    .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time));

  useEffect(() => {
    let active = true;
    setFailure('');
    api<CashDay>(`/api/admin/cash?date=${encodeURIComponent(date)}`).then(result => {
      if (active) setReport(result);
    }).catch(error => {
      if (active) {
        setReport(null);
        setFailure(error instanceof Error ? error.message : 'No pudimos cargar la caja.');
      }
    });
    return () => { active = false; };
  }, [date, refresh, bookings]);

  function showToday() {
    setDate(localToday());
    setRefresh(value => value + 1);
  }

  return <section aria-labelledby="admin-section-title" className="cash">
    <div className="admin-heading">
      <h1 id="admin-section-title">Caja</h1>
      <button type="button" className="admin-button" disabled={busy} onClick={() => setExpense(true)}><Minus size={18} aria-hidden="true" /> Registrar gasto</button>
    </div>
    <div className="admin-day-bar">
      <div className="admin-day-heading">
        <span className="admin-day-name">{dateLabel(date)}</span>
        <button type="button" className="admin-button admin-button--quiet" onClick={showToday}>Hoy</button>
      </div>
      <div className="admin-day-controls">
        <button type="button" className="admin-icon-button" aria-label="Día anterior" onClick={() => setDate(changeDay(date, -1))}><ChevronLeft aria-hidden="true" /></button>
        <input type="date" aria-label="Fecha de la caja" value={date} max={today}
          onChange={event => { if (event.target.validity.valid && event.target.value) setDate(event.target.value); }} />
        <button type="button" className="admin-icon-button" aria-label="Día siguiente" disabled={date >= today} onClick={() => setDate(changeDay(date, 1))}><ChevronRight aria-hidden="true" /></button>
      </div>
    </div>
    {failure ? <div className="admin-notice admin-notice--error" role="alert">{failure}
      <button type="button" className="admin-button admin-button--quiet" onClick={() => setRefresh(value => value + 1)}>Reintentar</button>
    </div> : !dayReport ? <p className="admin-loading" role="status">Cargando caja…</p> : <>
      <dl className="cash-totals" aria-label="Resumen del día en pesos argentinos">
        <div className="cash-result"><dt>Resultado del día</dt><dd>{formatMoney(dayReport.balanceCents)}</dd></div>
        <div><dt>Ingresos</dt><dd>{formatMoney(dayReport.incomeCents)}</dd></div>
        <div><dt>Gastos</dt><dd>{formatMoney(dayReport.expenseCents)}</dd></div>
      </dl>
      <h2 className="cash-heading">Movimientos del día</h2>
      {dayReport.entries.length > 0 ? <ul className="admin-rows cash-list">
        {dayReport.entries.map(entry => <Movement key={entry.id} entry={entry} busy={busy} reverse={() => setToReverse(entry)} />)}
      </ul> : <div className="admin-empty"><span className="admin-empty-icon"><Wallet size={23} aria-hidden="true" /></span><strong>Sin movimientos para esta fecha</strong></div>}
    </>}
    <h2 className="cash-heading">Turnos pendientes de cobro</h2>
    {pending.length > 0 ? <ul className="admin-rows cash-list">
      {pending.map(booking => <li key={booking.id} className="admin-row cash-row">
        <div className="admin-row-detail">
          <span>{dateLabel(booking.date, { day: 'numeric', month: 'short', year: 'numeric' })} · {booking.time}</span>
          <strong>{booking.name}</strong><span>{booking.treatmentName}</span>
        </div>
        <span className="cash-amount">{booking.bookedPriceCents == null ? 'Sin precio' : formatMoney(booking.bookedPriceCents)}</span>
        <ChargeBooking booking={booking} change={change} disabled={busy} saved={showToday} />
      </li>)}
    </ul> : <p className="cash-empty-pending">No hay turnos atendidos pendientes de cobro.</p>}
    {expense && <CashForm change={change} close={() => setExpense(false)} saved={showToday} />}
    {toReverse && <Dialog title={toReverse.kind === 'income' ? 'Anular cobro' : 'Anular gasto'} submitLabel="Confirmar anulación"
      close={() => setToReverse(null)} save={async () => {
        await change(`/api/admin/cash/${toReverse.id}/reverse`, { method: 'POST' }, 'Anulación registrada en la caja de hoy.');
        showToday();
      }}>
      <p><strong>{toReverse.description}</strong> · {formatMoney(toReverse.amountCents)}</p>
      <p className="admin-form-copy">El movimiento original quedará en el historial. La anulación se registrará hoy, {dateLabel(today, { day: 'numeric', month: 'long' })}.{toReverse.bookingId !== null && ' El turno volverá a quedar pendiente de cobro.'}</p>
    </Dialog>}
  </section>;
}
