export type PublicTreatment = { id: number; name: string; duration: number; active: boolean };
export type Treatment = PublicTreatment & { priceCents: number | null };
export type Client = { id: number; name: string; phone: string; active: boolean };
export type Slot = {
  id: number;
  date: string;
  time: string;
  duration: number;
  availableMinutes: number;
  blocked: boolean;
};
export type Booking = {
  id: number;
  clientId: number;
  bookedPriceCents: number | null;
  paidCents: number | null;
  slotId: number;
  treatmentId: number;
  date: string;
  time: string;
  duration: number;
  blockedThrough: string | null;
  treatmentName: string;
  name: string;
  phone: string;
  status: 'booked' | 'completed' | 'cancelled' | 'no-show';
};
export type Product = { id: number; name: string; quantity: number; minimum: number; unit: string; active: boolean };
export type AdminData = { treatments: Treatment[]; slots: Slot[]; bookings: Booking[]; products: Product[]; clients: Client[] };

export type CashEntry = {
  id: number;
  kind: 'income' | 'expense';
  amountCents: number;
  description: string;
  date: string;
  time: string;
  bookingId: number | null;
  reversesId: number | null;
  reversed: boolean;
};
export type CashDay = {
  date: string;
  incomeCents: number;
  expenseCents: number;
  balanceCents: number;
  entries: CashEntry[];
};

const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
export function formatMoney(cents: number): string {
  return pesos.format(cents / 100);
}

export function parseMoney(value: string): number | null {
  const input = value.trim();
  const grouped = /^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(input);
  const parts = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(grouped ? input.replaceAll('.', '') : input);
  if (!parts) return null;
  const cents = Number(parts[1] + (parts[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const hasBody = options.body !== undefined;
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method,
      headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
      body: hasBody ? JSON.stringify(options.body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new Error('No pudimos conectarnos. Revisá tu conexión y volvé a intentar.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new ApiError(data?.error ?? 'Algo salió mal. Volvé a intentar.', response.status);
  }
  return data as T;
}

const salonDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function localToday(): string {
  return salonDate.format(new Date());
}

export function changeDay(date: string, delta: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + delta);
  return value.toISOString().slice(0, 10);
}

export function dateLabel(date: string, options: Intl.DateTimeFormatOptions = {
  weekday: 'long', day: 'numeric', month: 'long',
}): string {
  return new Intl.DateTimeFormat('es-AR', { ...options, timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

export function durationLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function blockedThrough(time: string, minutes: number): string {
  const [hours, rest] = time.split(':').map(Number);
  const end = hours * 60 + rest + minutes;
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}
