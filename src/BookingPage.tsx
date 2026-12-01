import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Sparkles } from 'lucide-react'
import { api, ApiError, changeDay, dateLabel, durationLabel, localToday } from './api'
import type { Booking, Slot, PublicTreatment } from './api'
import TreatmentPicker from './TreatmentPicker'
import './booking.css'

type Catalog = { treatments: PublicTreatment[]; slots: Slot[] }
type Confirmation = Pick<Booking, 'date' | 'time' | 'treatmentName' | 'duration' | 'name'>

const DAYS_SHOWN = 5
const TREATMENT_MINUTES = 60

function matchingSlots(slots: Slot[], treatmentCount: number) {
  const requiredMinutes = Math.max(1, treatmentCount) * TREATMENT_MINUTES
  return slots.filter(slot => !slot.blocked && slot.availableMinutes >= requiredMinutes)
}

export default function BookingPage() {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [loadError, setLoadError] = useState('')
  const [treatmentIds, setTreatmentIds] = useState<number[]>([])
  const [selectedDate, setSelectedDate] = useState('')
  const [pageStart, setPageStart] = useState('')
  const [slotId, setSlotId] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const bookingHeading = useRef<HTMLHeadingElement>(null)
  const successHeading = useRef<HTMLHeadingElement>(null)
  const timeList = useRef<HTMLDivElement>(null)

  async function loadCatalog() {
    setLoadError('')
    try {
      const nextCatalog = await api<Catalog>('/api/catalog')
      setCatalog(nextCatalog)
      return nextCatalog
    } catch {
      setLoadError('No pudimos cargar los horarios. Volvé a intentar en un momento.')
    }
  }

  useEffect(() => { void loadCatalog() }, [])
  useEffect(() => { if (confirmation) successHeading.current?.focus() }, [confirmation])

  const treatments = catalog?.treatments.filter(treatment => treatment.active) ?? []
  const slots = matchingSlots(catalog?.slots ?? [], treatmentIds.length)
  const firstDate = slots[0]?.date
  const lastDate = slots.at(-1)?.date
  const today = localToday()
  const date = selectedDate || firstDate || today
  const firstVisibleDate = pageStart || firstDate || today
  const dates = Array.from({ length: DAYS_SHOWN }, (_, index) => changeDay(firstVisibleDate, index))
  const dateSlots = slots.filter(slot => slot.date === date)
  const chosenSlot = dateSlots.find(slot => slot.id === slotId)
  const totalDuration = durationLabel(treatmentIds.length * TREATMENT_MINUTES)
  const lastVisibleDate = dates[DAYS_SHOWN - 1]

  function chooseDate(nextDate: string) {
    setSelectedDate(nextDate)
    setSlotId(null)
    setFormError('')
  }

  function moveDates(direction: number) {
    const nextStart = changeDay(firstVisibleDate, direction * DAYS_SHOWN)
    const start = nextStart < today ? today : nextStart
    const end = changeDay(start, DAYS_SHOWN - 1)
    setPageStart(start)
    if (date < start || date > end) {
      const nextAvailable = slots.find(slot => slot.date >= start && slot.date <= end)
      chooseDate(nextAvailable?.date ?? start)
    }
  }

  function selectTreatments(ids: number[], source: Catalog | null = catalog) {
    const available = matchingSlots(source?.slots ?? [], ids.length)
    const nextDate = available.find(slot => slot.date >= date)?.date ?? available.at(-1)?.date ?? date
    setTreatmentIds(ids)
    setSelectedDate(nextDate)
    setPageStart(nextDate < firstVisibleDate || nextDate > lastVisibleDate ? nextDate : firstVisibleDate)
    if (!available.some(slot => slot.id === slotId)) setSlotId(null)
  }

  async function book(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || treatmentIds.length === 0) return
    if (!chosenSlot) {
      setFormError('Elegí un horario para confirmar tu turno.')
      timeList.current?.focus()
      return
    }
    const form = new FormData(event.currentTarget)
    setSaving(true)
    setFormError('')
    try {
      const { booking } = await api<{ booking: Confirmation }>('/api/bookings', {
        method: 'POST',
        body: { slotId: chosenSlot.id, treatmentIds, name: form.get('name'), phone: form.get('phone') },
      })
      setConfirmation(booking)
      await loadCatalog()
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setSlotId(null)
        setFormError(error.message)
        const nextCatalog = await loadCatalog()
        if (nextCatalog) {
          const activeIds = nextCatalog.treatments.filter(item => item.active).map(item => item.id)
          selectTreatments(treatmentIds.filter(id => activeIds.includes(id)), nextCatalog)
        }
        timeList.current?.focus()
      } else {
        setFormError(error instanceof Error ? error.message : 'No pudimos reservar tu turno. Volvé a intentar.')
      }
    } finally {
      setSaving(false)
    }
  }

  function reset() {
    setConfirmation(null)
    setTreatmentIds([])
    setSelectedDate('')
    setPageStart('')
    setSlotId(null)
    setFormError('')
    requestAnimationFrame(() => bookingHeading.current?.focus())
  }

  return (
    <div className={confirmation ? 'booking-page booking-complete' : 'booking-page'}>
      {!confirmation && (
        <div className="booking-intro">
          <h1 ref={bookingHeading} id="booking-title" tabIndex={-1}>Reservá <em>tu turno.</em></h1>
          <p>Elegí tus tratamientos y un horario disponible.</p>
        </div>
      )}

      <section className="booking-card" aria-labelledby={confirmation ? 'booking-confirmed-title' : 'booking-title'}>
        {confirmation ? (
          <div className="booking-success">
            <span className="booking-success-mark"><Check size={28} aria-hidden="true" /></span>
            <h1 id="booking-confirmed-title" ref={successHeading} tabIndex={-1}>¡Turno reservado!</h1>
            <p>{confirmation.name}, te esperamos en Sublime Gracia.</p>
            <div className="booking-confirmation">
              <div><CalendarDays size={19} aria-hidden="true" /><strong>{dateLabel(confirmation.date, { weekday: 'long', day: 'numeric', month: 'long' })}</strong></div>
              <div><Clock3 size={19} aria-hidden="true" /><span>{confirmation.time} h · {durationLabel(confirmation.duration)}</span></div>
              <div><Sparkles size={19} aria-hidden="true" /><span>{confirmation.treatmentName}</span></div>
            </div>
            <button type="button" className="booking-primary" onClick={reset} disabled={saving}>Reservar otro turno</button>
          </div>
        ) : (
          <>
            {!catalog && !loadError && <p className="booking-notice" role="status">Cargando tratamientos y horarios…</p>}
            {loadError && (
              <div className="booking-notice booking-notice-error" role="alert">
                <p>{loadError}</p>
                <button type="button" className="booking-retry" onClick={() => void loadCatalog()}>Volver a intentar</button>
              </div>
            )}
            {catalog && !loadError && treatments.length === 0 && <p className="booking-notice">Por el momento no hay tratamientos disponibles para reservar.</p>}

            {catalog && !loadError && treatments.length > 0 && (
              <form className="booking-form" onSubmit={book}>
                <div className="booking-section">
                  <div className="booking-treatment-heading">
                    <h2 className="booking-section-title" id="booking-treatment-title">Tratamientos</h2>
                    <span className="booking-duration" aria-live="polite">{treatmentIds.length > 0 && `Total ${totalDuration}`}</span>
                  </div>
                  <p className="booking-treatment-help" id="booking-treatment-help">Cada tratamiento dura una hora.</p>
                  <div role="group" aria-labelledby="booking-treatment-title" aria-describedby="booking-treatment-help">
                    <TreatmentPicker treatments={treatments} selectedIds={treatmentIds} disabled={saving} onChange={ids => {
                      selectTreatments(ids)
                      setFormError('')
                    }} />
                  </div>
                </div>

                <div className="booking-section" aria-labelledby="booking-date-title">
                  <h2 className="booking-section-title" id="booking-date-title">Elegí día y horario</h2>
                  <div className="booking-calendar-heading">
                    <span>{dateLabel(date, { month: 'long', year: 'numeric' })}</span>
                    <div className="booking-calendar-nav">
                      <button type="button" aria-label="Días anteriores" disabled={saving || !firstDate || firstVisibleDate <= today} onClick={() => moveDates(-1)}><ChevronLeft size={17} aria-hidden="true" /></button>
                      <button type="button" aria-label="Días siguientes" disabled={saving || !lastDate || lastVisibleDate >= lastDate} onClick={() => moveDates(1)}><ChevronRight size={17} aria-hidden="true" /></button>
                    </div>
                  </div>
                  <div className="booking-dates" role="group" aria-label="Día del turno">
                    {dates.map(day => {
                      const available = slots.some(slot => slot.date === day)
                      const fullDate = dateLabel(day, { weekday: 'long', day: 'numeric', month: 'long' })
                      return (
                        <button
                          key={day}
                          type="button"
                          className="booking-date"
                          aria-pressed={date === day}
                          aria-label={available ? fullDate : `${fullDate}, sin horarios`}
                          onClick={() => chooseDate(day)}
                          disabled={saving || !available}
                        >
                          <span>{dateLabel(day, { weekday: 'short' }).replace('.', '')}</span>
                          <strong>{day.slice(-2)}</strong>
                        </button>
                      )
                    })}
                  </div>
                  <div className="booking-time-group" ref={timeList} tabIndex={-1} role="group" aria-label="Horarios disponibles">
                    <span className="booking-field-label">Horarios disponibles</span>
                    {dateSlots.length ? (
                      <div className="booking-times">
                        {dateSlots.map(slot => (
                          <button key={slot.id} type="button" aria-pressed={slotId === slot.id} disabled={saving} onClick={() => { setSlotId(slot.id); setFormError('') }}>
                            <span>{slot.time}</span>{slotId === slot.id && <Check size={16} aria-hidden="true" />}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="booking-empty" role="status">
                        {slots.length ? 'Sin horarios para este día. Probá con otra fecha.' : treatmentIds.length > 1
                          ? 'No hay horarios para esta combinación. Probá con menos tratamientos.'
                          : 'No hay horarios disponibles por ahora.'}
                      </p>
                    )}
                  </div>
                </div>

                <div className="booking-section">
                  <h2 className="booking-section-title">Tus datos</h2>
                  <div className="booking-contact">
                    <label className="booking-field-label">Nombre y apellido
                      <input name="name" placeholder="Tu nombre" autoComplete="name" enterKeyHint="next" maxLength={100} required disabled={saving} />
                    </label>
                    <label className="booking-field-label">WhatsApp
                      <input name="phone" type="tel" placeholder="Ej. 11 1234 5678" autoComplete="tel" enterKeyHint="done" maxLength={30} required disabled={saving} />
                    </label>
                  </div>
                </div>
                <div className="booking-action">
                  {chosenSlot && treatmentIds.length > 0 && (
                    <p className="booking-review">
                      <CalendarDays size={19} aria-hidden="true" />
                      <span><strong>{dateLabel(chosenSlot.date)}</strong><span>{chosenSlot.time} h · {totalDuration}</span></span>
                    </p>
                  )}
                  {formError && <p className="booking-form-error" role="alert">{formError}</p>}
                  <button className="booking-primary" type="submit" disabled={saving || treatmentIds.length === 0 || dateSlots.length === 0}>
                    {saving ? 'Reservando…' : 'Confirmar mi turno'}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </section>

      <div className="booking-photo">
        <img src="/salon.webp" alt="Manos con manicura rosa sobre una tela satinada" loading="lazy" decoding="async" />
      </div>
    </div>
  )
}
