import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CalendarDays, Flower2, LockKeyhole, MapPin, MessageCircle } from 'lucide-react';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/dm-sans/latin-700.css';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import './styles.css';
import BookingPage from './BookingPage';
import Admin from './Admin';

const panel = /^\/panel\/?$/.test(location.pathname);
const demo = document.querySelector<HTMLMetaElement>('meta[name="salon-mode"]')?.content === 'demo';

function App() {
  return (
    <>
      <a className="skip-link" href="#contenido">Ir al contenido</a>
      <header className="site-header">
        <div className="site-bar">
          <a className="brand" href="/" aria-label="Sublime Gracia, inicio">
            <span className="brand-mark"><Flower2 size={22} strokeWidth={1.45} aria-hidden="true" /></span>
            <span className="brand-name">
              Sublime Gracia
              <small>Salón de belleza</small>
            </span>
          </a>
          {panel ? (
            <a className="site-nav-link" href="/" aria-label="Ver página de turnos">
              <CalendarDays size={16} aria-hidden="true" />
              Ver reservas
            </a>
          ) : (
            <a className="site-nav-link" href="/panel">
              <LockKeyhole size={16} aria-hidden="true" />
              Panel del salón
            </a>
          )}
        </div>
      </header>
      {demo && <div className="demo-notice">Demostración local · Datos de prueba</div>}
      <main id="contenido" className={panel ? 'page-main page-panel' : 'page-main'} tabIndex={-1}>
        {panel ? <Admin /> : <BookingPage />}
      </main>
      {!panel && <footer className="site-footer">
        <div className="footer-inner">
          <span>Sublime Gracia Salón</span>
          <div className="footer-contact">
            <a href="https://www.google.com/maps/search/?api=1&query=San+Juan+329%2C+Marcos+Paz%2C+Buenos+Aires" target="_blank" rel="noreferrer">
              <MapPin size={15} aria-hidden="true" /> San Juan 329, Marcos Paz
            </a>
            {!demo && (
              <a href="https://wa.me/5491153878539" target="_blank" rel="noreferrer">
                <MessageCircle size={15} aria-hidden="true" /> WhatsApp
              </a>
            )}
          </div>
        </div>
      </footer>}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
