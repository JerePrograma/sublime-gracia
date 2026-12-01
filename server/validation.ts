export class RequestError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function jsonObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || !body || Array.isArray(body)) {
    throw new RequestError(400, 'Revisá los datos enviados.')
  }
  return body as Record<string, unknown>
}

export function text(value: unknown, label: string, maximum: number) {
  const cleaned = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (!cleaned || cleaned.length > maximum) {
    throw new RequestError(400, `Ingresá ${label} (hasta ${maximum} caracteres).`)
  }
  return cleaned
}

export function integer(value: unknown, min: number, max: number, message: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RequestError(400, message)
  }
  return value
}

export function idValue(value: unknown) {
  return integer(value, 1, Number.MAX_SAFE_INTEGER, 'El registro seleccionado no es válido.')
}

export function phoneValue(value: unknown) {
  const phone = text(value, 'un teléfono con código de área', 35)
  const invalid = new RequestError(400, 'Ingresá un teléfono válido con código de área.')
  if (!/^\+?[0-9 ()-]+$/.test(phone)) throw invalid
  const international = phone.startsWith('+') || phone.startsWith('00')
  const digits = phone.replace(/\D/g, '').replace(/^00/, '')
  if (digits.length < 8 || digits.length > 15) throw invalid

  if (/^549\d{10}$/.test(digits)) return '+' + digits
  if (/^54\d{10}$/.test(digits)) return '+' + digits
  if (international) return '+' + digits

  const national = digits.replace(/^0/, '')
  const mobile = national.length === 12 ? national.match(/^(\d{2,4})15(\d{6,8})$/) : null
  if (mobile) return '+549' + mobile[1] + mobile[2]
  if (national.length === 10) return '+549' + national
  return digits
}

export function dateValue(value: unknown) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(value + 'T12:00:00Z')
    if (Number.isFinite(+date) && date.toISOString().slice(0, 10) === value) return value
  }
  throw new RequestError(400, 'Elegí una fecha válida.')
}
