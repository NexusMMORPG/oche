import { createRoot } from 'react-dom/client';
import '@fontsource-variable/archivo/wdth.css';
import './styles.css';
import App from './ui/App.tsx';
createRoot(document.getElementById('root')!).render(<App />);

// Hosts that cannot send the isolation headers get them from a service worker. It takes effect after one reload.
if (import.meta.env.PROD && !crossOriginIsolated && 'serviceWorker' in navigator) {
  const reload = () => { if (!sessionStorage.getItem('darts.isolated')) { sessionStorage.setItem('darts.isolated', '1'); location.reload(); } };
  navigator.serviceWorker.addEventListener('controllerchange', reload);
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}isolate.js`).then(() => { if (navigator.serviceWorker.controller) reload(); }).catch(() => {});
}
