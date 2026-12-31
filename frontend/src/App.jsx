import { lazy, Suspense } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { QrCode, ConciergeBell } from 'lucide-react';
import Toaster from './components/Toaster.jsx';

// Each app is its own download, so a guest phone never fetches the staff or
// owner screens (and vice versa). Saves bandwidth on every new phone.
const GuestApp = lazy(() => import('./guest/GuestApp.jsx'));
const DeskApp = lazy(() => import('./desk/DeskApp.jsx'));
const OwnerApp = lazy(() => import('./owner/OwnerApp.jsx'));
const Feedback = lazy(() => import('./guest/Feedback.jsx'));

// /guest/?room=<token>  -> guest app (opened from the room QR code)
// /desk                 -> staff screens
// /owner                -> Signmozo only: hotel subscriptions
export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<div className="center-screen"><div className="spinner" aria-label="Loading" /></div>}>
        <Routes>
          <Route path="/guest/*" element={<GuestApp />} />
          <Route path="/desk/*" element={<DeskApp />} />
          <Route path="/owner/*" element={<OwnerApp />} />
          <Route path="/feedback/:token" element={<Feedback />} />
          <Route path="*" element={<Landing />} />
        </Routes>
      </Suspense>
      <Toaster />
    </BrowserRouter>
  );
}

function Landing() {
  return (
    <div className="center-screen">
      <div className="card auth-card">
        <img className="logo" src="/favicon.svg" alt="" width="72" height="72" />
        <div className="brand brand-lg">Hotel Concierge</div>
        <p className="eyebrow">by Signmozo</p>
        <div className="landing-row">
          <QrCode size={22} />
          <p>Guests: scan the QR code in your room to open the concierge.</p>
        </div>
        <Link to="/desk" className="btn btn-primary btn-block">
          <ConciergeBell size={18} /> Staff login
        </Link>
      </div>
    </div>
  );
}
