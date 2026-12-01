import { Pencil, Plus, RotateCcw, Search, Users } from 'lucide-react';
import { useState } from 'react';
import AdminDialog from './AdminDialog';
import { dateLabel, durationLabel } from './api';
import type { Booking, Client } from './api';

type Change = (path: string, options: { method: string; body?: unknown }, success?: string) => Promise<void>;
type Action = (...args: Parameters<Change>) => void;

const statusLabels: Record<Booking['status'], string> = {
  booked: 'Reservado', completed: 'Atendido', cancelled: 'Cancelado', 'no-show': 'No asistió',
};

function searchText(value: string) {
  return value.toLocaleLowerCase('es-AR').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

export default function Clients({ clients, bookings, busy, change, act }: {
  clients: Client[]; bookings: Booking[]; busy: boolean; change: Change; act: Action;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(true);
  const [opened, setOpened] = useState<number | null>(null);
  const [editing, setEditing] = useState<Client | 'new' | null>(null);
  const current = editing === 'new' ? null : editing;
  const history = new Map<number, Booking[]>();
  for (const booking of bookings) {
    const existing = history.get(booking.clientId);
    if (existing) existing.push(booking);
    else history.set(booking.clientId, [booking]);
  }
  const term = searchText(query.trim());
  const digits = query.replace(/\D/g, '');
  function matches(name: string, phone: string) {
    return searchText(name).includes(term) || (digits.length > 0 && phone.replace(/\D/g, '').includes(digits));
  }
  const visible = clients.filter(client => client.active === active && (
    matches(client.name, client.phone) || history.get(client.id)?.some(booking => matches(booking.name, booking.phone))
  )).sort((left, right) => left.name.localeCompare(right.name, 'es-AR'));

  return (
    <section aria-labelledby="admin-section-title">
      <div className="admin-heading">
        <h1 id="admin-section-title">Clientas</h1>
        <button className="admin-button" disabled={busy} onClick={() => setEditing('new')}><Plus size={18} /> Agregar clienta</button>
      </div>
      <div className="admin-catalog-filter" role="group" aria-label="Estado de las fichas">
        <button type="button" aria-pressed={active} onClick={() => setActive(true)}>Activas</button>
        <button type="button" aria-pressed={!active} onClick={() => setActive(false)}>Eliminadas</button>
      </div>
      <label className="admin-search">
        <Search size={19} aria-hidden="true" />
        <input type="search" aria-label="Buscar por nombre o teléfono" placeholder="Buscar por nombre o teléfono" value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      {visible.length === 0 ? (
        <div className="admin-empty">
          <span className="admin-empty-icon" aria-hidden="true"><Users size={24} /></span>
          <strong>{term ? 'No encontramos clientas' : active ? 'Todavía no hay clientas activas' : 'No hay fichas eliminadas'}</strong>
          {term && <p>Probá con otro nombre o número de teléfono.</p>}
        </div>
      ) : (
        <div className="admin-rows">
          {visible.map(client => {
            const entries = history.get(client.id) ?? [];
            const expanded = opened === client.id;
            return (
              <article className="admin-client" key={client.id}>
                <div className="admin-row admin-client-row admin-treatment-row">
                  <div className="admin-client-icon" aria-hidden="true">{client.name.slice(0, 1).toUpperCase()}</div>
                  <div className="admin-row-detail">
                    <strong>{client.name}</strong>
                    <span>{entries.length} {entries.length === 1 ? 'turno' : 'turnos'}</span>
                    <a className="admin-phone" href={`tel:${client.phone}`}>{client.phone}</a>
                  </div>
                  <div className="admin-row-actions">
                    {entries.length > 0 && <button className="admin-button admin-button--outline" aria-expanded={expanded} onClick={() => setOpened(expanded ? null : client.id)}>
                      {expanded ? 'Cerrar historial' : 'Ver historial'}
                    </button>}
                    {active
                      ? <button className="admin-button admin-button--quiet" disabled={busy} onClick={() => setEditing(client)}><Pencil size={16} /> Editar</button>
                      : <button className="admin-button admin-button--outline" disabled={busy} onClick={() => act(`/api/admin/clients/${client.id}`, { method: 'PATCH', body: { active: true } }, 'Ficha reactivada.')}><RotateCcw size={16} /> Reactivar</button>}
                  </div>
                </div>
                {expanded && entries.length > 0 && <ul className="admin-history">
                  {entries.map(booking => <li key={booking.id}>
                    <span>{dateLabel(booking.date, { day: 'numeric', month: 'short', year: 'numeric' })} · {booking.time}</span>
                    <strong>{booking.treatmentName} · {durationLabel(booking.duration)}</strong>
                    <span className={`admin-badge admin-badge--${booking.status}`}>{statusLabels[booking.status]}</span>
                  </li>)}
                </ul>}
              </article>
            );
          })}
        </div>
      )}
      {editing && <AdminDialog title={current ? 'Editar ficha' : 'Agregar clienta'} submitLabel={current ? 'Guardar cambios' : 'Agregar clienta'} close={() => setEditing(null)}
        save={async form => {
          const body = { name: form.get('name'), phone: form.get('phone') };
          await change(current ? `/api/admin/clients/${current.id}` : '/api/admin/clients', { method: current ? 'PATCH' : 'POST', body }, current ? 'Ficha actualizada.' : 'Ficha creada.');
          setActive(true);
          setQuery('');
        }}
        remove={current ? {
          confirmation: `¿Eliminar la ficha de ${current.name}? Sus turnos quedan en el historial y podés reactivarla desde Eliminadas.`,
          action: () => change(`/api/admin/clients/${current.id}`, { method: 'DELETE' }, 'Ficha eliminada.'),
        } : undefined}>
        <label>Nombre y apellido<input name="name" required maxLength={100} defaultValue={current?.name} autoComplete="off" /></label>
        <label>Teléfono con código de área<input name="phone" type="tel" required maxLength={35} defaultValue={current?.phone} autoComplete="off" /></label>
      </AdminDialog>}
    </section>
  );
}
