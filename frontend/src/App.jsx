
import { useEffect, useState, useCallback } from 'react';
import api from './api';
import BuilderPortal from './BuilderPortal';
import StoreManagerPortal from './StoreManagerPortal';

export default function App() {
  const [view, setView] = useState('home');
  const [materials, setMaterials] = useState([]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loadingMaterials, setLoadingMaterials] = useState(false);

  // Restore saved user session
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem('jengapole_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  // Fetch materials from Django API
  const fetchMaterials = useCallback(async () => {
    setLoadingMaterials(true);

    try {
      const res = await api.get('/materials/');

      const list = Array.isArray(res.data)
        ? res.data
        : res.data?.results || [];

      setMaterials(list);
    } catch (err) {
      console.error('Failed to fetch materials:', err);
      setMaterials([]);
    } finally {
      setLoadingMaterials(false);
    }
  }, []);

  // Fetch materials when the application first loads
  useEffect(() => {
    fetchMaterials();
  }, [fetchMaterials]);

  // Refresh materials whenever the user returns to Home Page
  useEffect(() => {
    if (view === 'home') {
      fetchMaterials();
    }
  }, [view, fetchMaterials]);

  // Restore the portal when a saved user exists
  useEffect(() => {
    if (user) {
      setView('portal');
    }
  }, [user]);

  // Login function
  async function handleLogin(e) {
    e.preventDefault();
    setError('');

    try {
      const res = await api.post('/auth/login/', {
        email,
        password,
      });

      if (!res.data.access) {
        throw new Error('Login response did not contain an access token.');
      }

      localStorage.setItem('access_token', res.data.access);

      if (res.data.refresh) {
        localStorage.setItem('refresh_token', res.data.refresh);
      }

      const profile = res.data.user || {
        email,
        role: res.data.role || 'BUILDER',
      };

      localStorage.setItem(
        'jengapole_user',
        JSON.stringify(profile)
      );

      setUser(profile);
      setView('portal');

      setPassword('');
    } catch (err) {
      console.error('Login error:', err);

      setError(
        err.response?.data?.detail ||
        err.response?.data?.error ||
        err.message ||
        'Sign in failed. Check your email and password.'
      );
    }
  }

  // Logout function
  function handleLogout() {
    localStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
    localStorage.removeItem('jengapole_user');

    setUser(null);
    setEmail('');
    setPassword('');
    setError('');
    setView('home');
  }

  // Build complete material image URL
  function getMaterialImage(photo) {
    if (!photo) return '';

    if (photo.startsWith('http')) {
      return photo;
    }

    const path = photo.startsWith('/')
      ? photo
      : `/${photo}`;

    return `http://127.0.0.1:8001${path}`;
  }

  // LOGIN PAGE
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
              <i className="bi bi-arrow-left me-1"></i>
              Home
            </button>

            <span className="fw-bold text-warning">
              JengaPole
            </span>
          </div>

          <h4 className="fw-bold mb-1">Sign In</h4>

          <p className="text-muted small mb-3">
            Use your Builder or Store Manager account.
          </p>

          <form onSubmit={handleLogin}>
            <div className="mb-3">
              <label className="form-label small fw-semibold">
                Email
              </label>

              <input
                type="email"
                className="form-control"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter your email"
                required
              />
            </div>

            <div className="mb-3">
              <label className="form-label small fw-semibold">
                Password
              </label>

              <input
                type="password"
                className="form-control"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                required
              />
            </div>

            {error && (
              <div className="alert alert-danger small py-2">
                {error}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-warning fw-bold w-100"
            >
              Sign In
            </button>
          </form>
        </div>
      </div>
    );
  }

  // BUILDER AND STORE MANAGER PORTALS
  if (view === 'portal' && user) {
    if (user.role === 'BUILDER') {
      return (
        <BuilderPortal
          user={user}
          onLogout={handleLogout}
        />
      );
    }

    if (user.role === 'STORE_MANAGER') {
      return (
        <StoreManagerPortal
          user={user}
          onLogout={handleLogout}
        />
      );
    }

    // Handle unknown roles safely
    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center bg-light">
        <div className="card shadow-sm border-0 rounded-4 p-4 text-center">
          <h5 className="fw-bold">Access Denied</h5>
          <p className="text-muted">
            Your account does not have a recognized role.
          </p>

          <button
            className="btn btn-warning"
            onClick={handleLogout}
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  // HOME PAGE
  return (
    <div className="min-vh-100 bg-light">

      {/* NAVIGATION */}
      <nav className="navbar navbar-expand-lg bg-white shadow-sm sticky-top py-3">
        <div className="container">

          <a
            className="navbar-brand fw-bold fs-4 text-dark"
            href="#top"
          >
            <i className="bi bi-bricks text-warning me-2"></i>
            JengaPole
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

      {/* HERO SECTION */}
      <header id="top" className="bg-dark text-white py-5">
        <div className="container py-4">

          <span className="badge bg-warning text-dark mb-3">
            Build Polepole • M-Pesa Escrow
          </span>

          <h1 className="display-5 fw-bold mb-3">
            Lock Building Materials Bit by Bit.
          </h1>

          <p
            className="lead text-light opacity-75 mb-4"
            style={{ maxWidth: 600 }}
          >
            Save via M-Pesa into virtual material escrow
            and release stock to your fundi with a 6-digit PIN.
          </p>

          <button
            type="button"
            className="btn btn-warning btn-lg fw-bold px-4"
            onClick={() => setView('login')}
          >
            Get Started
            <i className="bi bi-arrow-right ms-1"></i>
          </button>

        </div>
      </header>

      {/* MATERIAL CATALOG */}
      <section className="container py-5">

        <div className="d-flex justify-content-between align-items-center mb-4">
          <div>
            <h3 className="fw-bold mb-1">
              Available Materials
            </h3>

            <p className="text-muted small mb-0">
              Browse available construction materials.
            </p>
          </div>

          <button
            type="button"
            className="btn btn-outline-dark btn-sm"
            onClick={fetchMaterials}
            disabled={loadingMaterials}
          >
            <i className="bi bi-arrow-clockwise me-1"></i>
            {loadingMaterials ? 'Loading...' : 'Refresh'}
          </button>
        </div>

        {loadingMaterials && materials.length === 0 ? (
          <div className="text-center py-5">
            <div
              className="spinner-border text-warning"
              role="status"
            ></div>

            <p className="text-muted mt-3">
              Loading materials...
            </p>
          </div>
        ) : materials.length === 0 ? (
          <div className="alert alert-secondary">
            No materials found.

            <br />

            Check your Django API:

            <code className="ms-1">
              http://127.0.0.1:8001/api/materials/
            </code>
          </div>
        ) : (
          <div className="row g-4">

            {materials.map((m) => (
              <div
                className="col-sm-6 col-lg-4"
                key={m.id}
              >
                <div className="card h-100 border-0 shadow-sm rounded-4 overflow-hidden">

                  {/* MATERIAL PHOTO */}
                  {m.photo && (
                    <img
                      src={getMaterialImage(m.photo)}
                      alt={m.name || 'Construction material'}
                      className="card-img-top"
                      style={{
                        height: '180px',
                        width: '100%',
                        objectFit: 'cover',
                      }}
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  )}

                  {/* MATERIAL DETAILS */}
                  <div className="card-body">

                    <div className="d-flex justify-content-between align-items-start gap-2">

                      <h5 className="fw-bold mb-1">
                        {m.name}
                      </h5>

                      <span className="badge bg-dark text-warning">
                        Ksh {m.unit_price}
                      </span>

                    </div>

                    <p className="text-muted small mb-0">
                      {m.category || 'Building Material'}
                      {' • '}
                      {m.stock_quantity ?? 0}
                      {' '}
                      {m.unit || 'units'}
                    </p>

                    {Number(m.stock_quantity) > 0 ? (
                      <span className="badge bg-success-subtle text-success mt-3">
                        In Stock
                      </span>
                    ) : (
                      <span className="badge bg-danger-subtle text-danger mt-3">
                        Out of Stock
                      </span>
                    )}

                  </div>

                </div>
              </div>
            ))}

          </div>
        )}

      </section>

      {/* FOOTER */}
      <footer className="bg-dark text-white py-4 mt-5">
        <div className="container text-center">

          <h5 className="fw-bold">
            <i className="bi bi-bricks text-warning me-2"></i>
            JengaPole
          </h5>

          <p className="text-white-50 small mb-0">
            Build Polepole. Pay Safely. Collect Securely.
          </p>

          <p className="text-white-50 small mt-2 mb-0">
            © {new Date().getFullYear()} JengaPole. All rights reserved.
          </p>

        </div>
      </footer>

    </div>
  );
}
