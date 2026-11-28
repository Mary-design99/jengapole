import { useEffect, useState } from 'react';
import api from './api';
import BuilderPortal from './BuilderPortal';
import StoreManagerPortal from './StoreManagerPortal';

export default function App() {
  const [view, setView] = useState('home'); // 'home' | 'login' | 'portal'
  const [materials, setMaterials] = useState([]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem('jengapole_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    api
      .get('/materials/')
      .then((res) => setMaterials(Array.isArray(res.data) ? res.data : []))
      .catch(() => setMaterials([]));
  }, []);

  useEffect(() => {
    if (user) {
      setView('portal');
    }
  }, [user]);

  async function handleLogin(e) {
    e.preventDefault();
    setError('');
    try {
      const res = await api.post('/auth/login/', { email, password });
      localStorage.setItem('access_token', res.data.access);
      const profile = res.data.user || {
        email,
        role: res.data.role || 'BUILDER',
      };
      localStorage.setItem('jengapole_user', JSON.stringify(profile));
      setUser(profile);
      setView('portal');
    } catch (err) {
      setError(
        err.response?.data?.detail ||
          err.response?.data?.error ||
          'Sign in failed. Check your email and password.'
      );
    }
  }

  function handleLogout() {
    localStorage.removeItem('access_token');
    localStorage.removeItem('jengapole_user');
    setUser(null);
    setEmail('');
    setPassword('');
    setView('home');
  }

  if (view === 'login') {
    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center bg-dark p-3">
        <div
          className="card border-0 shadow-lg rounded-4 p-4"
          style={{ maxWidth: 420, width: '100%' }}
        >
          <div className="d-flex justify-content-between align-items-center mb-3">
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              onClick={() => setView('home')}
            >
              <i className="bi bi-arrow-left me-1"></i> Home
            </button>
            <span className="fw-bold text-warning">JengaPole</span>
          </div>
          <h4 className="fw-bold mb-1">Sign In</h4>
          <p className="text-muted small mb-3">
            Use your Builder or Store Manager account.
          </p>

          <form onSubmit={handleLogin}>
            <div className="mb-3">
              <label className="form-label small fw-semibold">Email</label>
              <input
                type="email"
                className="form-control"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="mb-3">
              <label className="form-label small fw-semibold">Password</label>
              <input
                type="password"
                className="form-control"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            {error && <div className="alert alert-danger small py-2">{error}</div>}
            <button type="submit" className="btn btn-warning fw-bold w-100">
              Sign In
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (view === 'portal' && user) {
    if (user.role === 'BUILDER') {
      return <BuilderPortal user={user} onLogout={handleLogout} />;
    }

    return <StoreManagerPortal user={user} onLogout={handleLogout} />;
  }

  return (
    <div className="min-vh-100 bg-light">
      <nav className="navbar navbar-expand-lg bg-white shadow-sm sticky-top py-3">
        <div className="container">
          <a className="navbar-brand fw-bold fs-4 text-dark" href="#top">
            <i className="bi bi-bricks text-warning me-2"></i>JengaPole
          </a>
          <button
            type="button"
            className="btn btn-warning fw-bold px-4"
            onClick={() => setView('login')}
          >
            Sign In
          </button>
        </div>
      </nav>

      <header id="top" className="bg-dark text-white py-5">
        <div className="container py-4">
          <span className="badge bg-warning text-dark mb-3">
            Build Polepole • M-Pesa Escrow
          </span>
          <h1 className="display-5 fw-bold mb-3">
            Lock Building Materials Bit by Bit.
          </h1>
          <p className="lead text-light opacity-75 mb-4" style={{ maxWidth: 600 }}>
            Save via M-Pesa into virtual material escrow and release stock to your
            fundi with a 6-digit PIN.
          </p>
          <button
            type="button"
            className="btn btn-warning btn-lg fw-bold px-4"
            onClick={() => setView('login')}
          >
            Get Started <i className="bi bi-arrow-right ms-1"></i>
          </button>
        </div>
      </header>

      <section className="container py-5">
        <h3 className="fw-bold mb-4">Available Materials</h3>
        {materials.length === 0 ? (
          <div className="alert alert-secondary">
            No materials returned from <code>/api/materials/</code> yet—add items
            in Django or test login to continue.
          </div>
        ) : (
          <div className="row g-4">
            {materials.map((m) => (
              <div className="col-sm-6 col-lg-4" key={m.id}>
                <div className="card h-100 border-0 shadow-sm rounded-4 overflow-hidden">
                  {m.photo && (
                    <img
                      src={
                        m.photo.startsWith('http')
                          ? m.photo
                          : `http://127.0.0.1:8001${m.photo}`
                      }
                      alt={m.name}
                      className="card-img-top"
                      style={{ height: 180, objectFit: 'cover' }}
                    />
                  )}
                  <div className="card-body">
                    <div className="d-flex justify-content-between align-items-start">
                      <h5 className="fw-bold mb-1">{m.name}</h5>
                      <span className="badge bg-dark text-warning">
                        Ksh {m.unit_price}
                      </span>
                    </div>
                    <p className="text-muted small mb-0">
                      {m.category} • {m.stock_quantity} {m.unit}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
