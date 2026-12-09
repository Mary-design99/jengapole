import { useEffect, useState } from 'react';
import api, { extractApiError, resolveMediaUrl } from './api';
import BuilderPortal from './BuilderPortal';
import StoreManagerPortal from './StoreManagerPortal';

const CURRENT_YEAR = new Date().getFullYear();
const CATEGORIES = [
  'All',
  'Cement',
  'Walling',
  'Steel',
  'Roofing',
  'Aggregates',
  'Timber',
  'Plumbing',
  'Electrical',
  'Paint & Finishing',
  'Hardware & Fasteners',
  'Waterproofing',
];

function stockBadge(mat) {
  const status = mat.stock_status || (Number(mat.stock_quantity) > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK');
  if (status === 'OUT_OF_STOCK') {
    return { label: 'Out of Stock', cls: 'bg-danger-subtle text-danger' };
  }
  if (status === 'LOW_STOCK') {
    return { label: 'Low Stock', cls: 'bg-warning-subtle text-dark' };
  }
  return { label: 'In Stock', cls: 'bg-success-subtle text-success' };
}

export default function App() {
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem('jengapole_user');
      const token = localStorage.getItem('access_token');
      return saved && token ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [view, setView] = useState(() => (user ? 'portal' : 'home'));
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'register'
  const [preselectedMaterialId, setPreselectedMaterialId] = useState('');

  // Catalog state
  const [materials, setMaterials] = useState([]);
  const [loadingMaterials, setLoadingMaterials] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');

  // Login form state
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register form state
  const [regRole, setRegRole] = useState('BUILDER');
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regFirstName, setRegFirstName] = useState('');
  const [regLastName, setRegLastName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regHardwareName, setRegHardwareName] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');

  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState('');

  async function refreshCatalog() {
    setLoadingMaterials(true);
    setCatalogError('');
    try {
      const res = await api.get('/materials/');
      const list = Array.isArray(res.data) ? res.data : res.data?.results || [];
      setMaterials(list);
    } catch (err) {
      setCatalogError(extractApiError(err, 'Could not load materials from the server.'));
    } finally {
      setLoadingMaterials(false);
    }
  }

  // Verify persisted session & fetch public catalog on mount
  useEffect(() => {
    let active = true;

    async function bootstrap() {
      try {
        const res = await api.get('/materials/');
        if (active) {
          const list = Array.isArray(res.data) ? res.data : res.data?.results || [];
          setMaterials(list);
        }
      } catch (err) {
        if (active) {
          setCatalogError(extractApiError(err, 'Could not reach JengaPole backend.'));
        }
      }

      if (localStorage.getItem('access_token')) {
        try {
          const meRes = await api.get('/auth/me/');
          if (active && meRes.data) {
            localStorage.setItem('jengapole_user', JSON.stringify(meRes.data));
            setUser(meRes.data);
          }
        } catch {
          // Interceptor handles 401 expiry
        }
      }
    }

    bootstrap();

    function onAuthExpired() {
      setUser(null);
      setView('login');
      setAuthMode('login');
      setAuthError('Your session expired. Please sign in again.');
    }

    window.addEventListener('jengapole:auth-expired', onAuthExpired);
    return () => {
      active = false;
      window.removeEventListener('jengapole:auth-expired', onAuthExpired);
    };
  }, []);

  function openAuth(mode = 'login', materialId = '') {
    setAuthMode(mode);
    setAuthError('');
    if (materialId) setPreselectedMaterialId(String(materialId));
    setView('auth');
  }

  function handleUserUpdated(updatedProfile) {
    localStorage.setItem('jengapole_user', JSON.stringify(updatedProfile));
    setUser(updatedProfile);
  }

  async function handleLogin(e) {
    e.preventDefault();
    setAuthError('');
    setAuthSubmitting(true);

    try {
      const res = await api.post('/auth/login/', {
        email: loginIdentifier.trim(),
        password: loginPassword,
      });

      if (!res.data?.access) {
        throw new Error('Login response did not contain an access token.');
      }

      localStorage.setItem('access_token', res.data.access);
      if (res.data.refresh) {
        localStorage.setItem('refresh_token', res.data.refresh);
      }

      const profile = res.data.user;
      localStorage.setItem('jengapole_user', JSON.stringify(profile));
      setUser(profile);
      setLoginPassword('');
      setView('portal');
    } catch (err) {
      setAuthError(
        extractApiError(err, 'Sign in failed. Check your email/username and password.')
      );
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleRegister(e) {
    e.preventDefault();
    setAuthError('');

    if (regPassword !== regConfirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }

    if (regRole === 'STORE_MANAGER' && !regHardwareName.trim()) {
      setAuthError('Please enter your hardware store name.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const res = await api.post('/auth/register/', {
        username: regUsername.trim(),
        email: regEmail.trim(),
        first_name: regFirstName.trim(),
        last_name: regLastName.trim(),
        phone_number: regPhone.trim(),
        role: regRole,
        hardware_name: regRole === 'STORE_MANAGER' ? regHardwareName.trim() : '',
        password: regPassword,
      });

      localStorage.setItem('access_token', res.data.access);
      if (res.data.refresh) {
        localStorage.setItem('refresh_token', res.data.refresh);
      }
      localStorage.setItem('jengapole_user', JSON.stringify(res.data.user));
      setUser(res.data.user);
      setRegPassword('');
      setRegConfirmPassword('');
      setView('portal');
    } catch (err) {
      setAuthError(extractApiError(err, 'Registration failed. Please check your details.'));
    } finally {
      setAuthSubmitting(false);
    }
  }

  function handleLogout() {
    localStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
    localStorage.removeItem('jengapole_user');
    setUser(null);
    setLoginPassword('');
    setAuthError('');
    setPreselectedMaterialId('');
    setView('home');
    refreshCatalog();
  }

  // AUTH PAGE (Sign In & Create Account)
  if (view === 'auth' || view === 'login') {
    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center jp-hero p-3">
        <div
          className="card border-0 shadow-lg rounded-4 p-4"
          style={{ maxWidth: authMode === 'register' ? 520 : 430, width: '100%' }}
        >
          <div className="d-flex justify-content-between align-items-center mb-3">
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              onClick={() => setView('home')}
            >
              <i className="bi bi-arrow-left me-1"></i>
              Catalog
            </button>
            <span className="fw-bold text-dark">
              <i className="bi bi-bricks text-warning me-1"></i>JengaPole
            </span>
          </div>

          <ul className="nav nav-pills nav-fill bg-light rounded-3 p-1 mb-4">
            <li className="nav-item">
              <button
                type="button"
                className={`nav-link fw-semibold ${authMode === 'login' ? 'active bg-dark text-warning' : 'text-dark'}`}
                onClick={() => {
                  setAuthMode('login');
                  setAuthError('');
                }}
              >
                Sign In
              </button>
            </li>
            <li className="nav-item">
              <button
                type="button"
                className={`nav-link fw-semibold ${authMode === 'register' ? 'active bg-dark text-warning' : 'text-dark'}`}
                onClick={() => {
                  setAuthMode('register');
                  setAuthError('');
                }}
              >
                Create Account
              </button>
            </li>
          </ul>

          {authError && (
            <div className="alert alert-danger small py-2 mb-3">{authError}</div>
          )}

          {authMode === 'login' ? (
            <form onSubmit={handleLogin}>
              <div className="mb-3">
                <label className="form-label small fw-semibold">
                  Email or Username
                </label>
                <input
                  type="text"
                  className="form-control"
                  value={loginIdentifier}
                  onChange={(e) => setLoginIdentifier(e.target.value)}
                  placeholder="e.g. builder@jengapole.co.ke or username"
                  autoComplete="username"
                  required
                />
              </div>

              <div className="mb-3">
                <label className="form-label small fw-semibold">Password</label>
                <input
                  type="password"
                  className="form-control"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  required
                />
              </div>

              <button
                type="submit"
                className="btn btn-warning fw-bold w-100 py-2"
                disabled={authSubmitting}
              >
                {authSubmitting ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleRegister}>
              <div className="mb-3">
                <label className="form-label small fw-semibold">Account Type</label>
                <div className="row g-2">
                  <div className="col-6">
                    <button
                      type="button"
                      className={`btn w-100 text-start border rounded-3 p-2 ${
                        regRole === 'BUILDER'
                          ? 'border-warning bg-warning-subtle text-dark'
                          : 'btn-light'
                      }`}
                      onClick={() => setRegRole('BUILDER')}
                    >
                      <div className="fw-bold small">
                        <i className="bi bi-house-heart me-1"></i>Builder
                      </div>
                      <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                        Lock materials &amp; pay polepole
                      </div>
                    </button>
                  </div>
                  <div className="col-6">
                    <button
                      type="button"
                      className={`btn w-100 text-start border rounded-3 p-2 ${
                        regRole === 'STORE_MANAGER'
                          ? 'border-warning bg-warning-subtle text-dark'
                          : 'btn-light'
                      }`}
                      onClick={() => setRegRole('STORE_MANAGER')}
                    >
                      <div className="fw-bold small">
                        <i className="bi bi-shop me-1"></i>Store Manager
                      </div>
                      <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                        Sell stock &amp; verify PINs
                      </div>
                    </button>
                  </div>
                </div>
              </div>

              {regRole === 'STORE_MANAGER' && (
                <div className="mb-3">
                  <label className="form-label small fw-semibold">Hardware Store Name</label>
                  <input
                    type="text"
                    className="form-control"
                    value={regHardwareName}
                    onChange={(e) => setRegHardwareName(e.target.value)}
                    placeholder="e.g. Kisii Builders Hardware"
                    required
                  />
                </div>
              )}

              <div className="row g-2 mb-3">
                <div className="col-6">
                  <label className="form-label small fw-semibold">First Name</label>
                  <input
                    type="text"
                    className="form-control"
                    value={regFirstName}
                    onChange={(e) => setRegFirstName(e.target.value)}
                    placeholder="Mary"
                  />
                </div>
                <div className="col-6">
                  <label className="form-label small fw-semibold">Last Name</label>
                  <input
                    type="text"
                    className="form-control"
                    value={regLastName}
                    onChange={(e) => setRegLastName(e.target.value)}
                    placeholder="Nyarangi"
                  />
                </div>
              </div>

              <div className="row g-2 mb-3">
                <div className="col-6">
                  <label className="form-label small fw-semibold">Username</label>
                  <input
                    type="text"
                    className="form-control"
                    value={regUsername}
                    onChange={(e) => setRegUsername(e.target.value)}
                    placeholder="mary_builder"
                    required
                  />
                </div>
                <div className="col-6">
                  <label className="form-label small fw-semibold">M-Pesa Phone</label>
                  <input
                    type="tel"
                    className="form-control"
                    value={regPhone}
                    onChange={(e) => setRegPhone(e.target.value)}
                    placeholder="0712345678"
                  />
                </div>
              </div>

              <div className="mb-3">
                <label className="form-label small fw-semibold">Email</label>
                <input
                  type="email"
                  className="form-control"
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                />
              </div>

              <div className="row g-2 mb-3">
                <div className="col-6">
                  <label className="form-label small fw-semibold">Password</label>
                  <input
                    type="password"
                    className="form-control"
                    minLength={6}
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    placeholder="Min 6 chars"
                    required
                  />
                </div>
                <div className="col-6">
                  <label className="form-label small fw-semibold">Confirm</label>
                  <input
                    type="password"
                    className="form-control"
                    minLength={6}
                    value={regConfirmPassword}
                    onChange={(e) => setRegConfirmPassword(e.target.value)}
                    placeholder="Repeat password"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                className="btn btn-warning fw-bold w-100 py-2"
                disabled={authSubmitting}
              >
                {authSubmitting ? 'Creating account...' : 'Create Account'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // PORTALS
  if (view === 'portal' && user) {
    if (user.role === 'BUILDER') {
      return (
        <BuilderPortal
          user={user}
          onLogout={handleLogout}
          onGoHome={() => {
            setView('home');
            refreshCatalog();
          }}
          onUserUpdated={handleUserUpdated}
          initialMaterialId={preselectedMaterialId}
          onClearInitialMaterial={() => setPreselectedMaterialId('')}
        />
      );
    }

    if (user.role === 'STORE_MANAGER') {
      return (
        <StoreManagerPortal
          user={user}
          onLogout={handleLogout}
          onGoHome={() => {
            setView('home');
            refreshCatalog();
          }}
          onUserUpdated={handleUserUpdated}
        />
      );
    }

    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center bg-light">
        <div className="card shadow-sm border-0 rounded-4 p-4 text-center">
          <h5 className="fw-bold">Access Denied</h5>
          <p className="text-muted">Your account does not have a recognized role.</p>
          <button className="btn btn-warning" onClick={handleLogout}>
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  const filteredMaterials = materials.filter((m) => {
    const matchesCat =
      selectedCategory === 'All' ||
      (m.category || '').toLowerCase() === selectedCategory.toLowerCase();
    const q = searchQuery.trim().toLowerCase();
    const matchesQuery =
      !q ||
      (m.name || '').toLowerCase().includes(q) ||
      (m.store_name || '').toLowerCase().includes(q) ||
      (m.category || '').toLowerCase().includes(q);
    return matchesCat && matchesQuery;
  });

  const storeCount = new Set(materials.map((m) => m.store_name).filter(Boolean)).size;

  return (
    <div className="min-vh-100 d-flex flex-column bg-light">
      {/* NAVIGATION */}
      <nav className="navbar navbar-expand-lg bg-white shadow-sm sticky-top py-3">
        <div className="container">
          <a className="navbar-brand fw-bold fs-4 text-dark" href="#top">
            <i className="bi bi-bricks text-warning me-2"></i>
            JengaPole
          </a>

          <div className="d-flex align-items-center gap-2">
            {user ? (
              <>
                <button
                  type="button"
                  className="btn btn-dark fw-semibold px-3"
                  onClick={() => setView('portal')}
                >
                  <i className="bi bi-speedometer2 me-1 text-warning"></i>
                  My Portal
                </button>
                <button
                  type="button"
                  className="btn btn-outline-secondary"
                  onClick={handleLogout}
                >
                  Sign Out
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-outline-dark fw-semibold"
                  onClick={() => openAuth('login')}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  className="btn btn-warning fw-bold px-3"
                  onClick={() => openAuth('register')}
                >
                  Get Started
                </button>
              </>
            )}
          </div>
        </div>
      </nav>

      {/* HERO SECTION */}
      <header id="top" className="jp-hero text-white py-5">
        <div className="container py-3">
          <div className="row align-items-center g-4">
            <div className="col-lg-7">
              <span className="badge bg-warning text-dark mb-3 px-3 py-2">
                Build Polepole • M-Pesa Material Escrow
              </span>
              <h1 className="display-5 fw-bold mb-3">
                Lock Building Materials Bit by Bit.
              </h1>
              <p className="lead text-light opacity-75 mb-4" style={{ maxWidth: 580 }}>
                Deposit via M-Pesa into verified hardware escrow, beat material price
                swings, and release stock to your fundi only with a 6-digit anti-theft PIN.
              </p>
              <div className="d-flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-warning btn-lg fw-bold px-4"
                  onClick={() => (user ? setView('portal') : openAuth('register'))}
                >
                  {user ? 'Go to My Portal' : 'Start Locking Materials'}
                  <i className="bi bi-arrow-right ms-2"></i>
                </button>
                <a href="#catalog" className="btn btn-outline-light btn-lg px-4">
                  Browse Catalog
                </a>
              </div>
            </div>
            <div className="col-lg-5">
              <div className="row g-3">
                <div className="col-6">
                  <div className="bg-white bg-opacity-10 rounded-4 p-3 border border-white border-opacity-10">
                    <div className="text-warning fw-bold fs-4 jp-tabular">
                      {materials.length}
                    </div>
                    <div className="small text-white-50">Active Materials</div>
                  </div>
                </div>
                <div className="col-6">
                  <div className="bg-white bg-opacity-10 rounded-4 p-3 border border-white border-opacity-10">
                    <div className="text-warning fw-bold fs-4 jp-tabular">
                      {storeCount || 1}
                    </div>
                    <div className="small text-white-50">Verified Stores</div>
                  </div>
                </div>
                <div className="col-12">
                  <div className="bg-white bg-opacity-10 rounded-4 p-3 border border-white border-opacity-10">
                    <div className="d-flex align-items-center gap-2 text-success fw-semibold mb-1">
                      <i className="bi bi-shield-check"></i>
                      6-Digit Fundi PIN Protection
                    </div>
                    <div className="small text-white-50">
                      Store managers verify the exact quantity, material, and fundi name
                      before dispatching a single bag or stone.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* HOW IT WORKS */}
      <section className="bg-white border-bottom py-4">
        <div className="container">
          <div className="row g-3 text-start">
            <div className="col-md-4">
              <div className="d-flex align-items-start gap-3">
                <span className="badge bg-warning text-dark rounded-circle p-2 px-3 fs-6">
                  1
                </span>
                <div>
                  <h6 className="fw-bold mb-1">Set a Material Goal</h6>
                  <p className="text-muted small mb-0">
                    Pick cement, steel, timber, or blocks from a partner hardware store.
                  </p>
                </div>
              </div>
            </div>
            <div className="col-md-4">
              <div className="d-flex align-items-start gap-3">
                <span className="badge bg-success text-white rounded-circle p-2 px-3 fs-6">
                  2
                </span>
                <div>
                  <h6 className="fw-bold mb-1">Deposit Polepole via M-Pesa</h6>
                  <p className="text-muted small mb-0">
                    Every deposit from Ksh 200 immediately locks material units in escrow.
                  </p>
                </div>
              </div>
            </div>
            <div className="col-md-4">
              <div className="d-flex align-items-start gap-3">
                <span className="badge bg-dark text-warning rounded-circle p-2 px-3 fs-6">
                  3
                </span>
                <div>
                  <h6 className="fw-bold mb-1">Dispatch with 6-Digit PIN</h6>
                  <p className="text-muted small mb-0">
                    Send your fundi with a one-time PIN for exact physical pickup.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* MATERIAL CATALOG */}
      <section id="catalog" className="container py-5 flex-grow-1">
        <div className="d-flex flex-wrap justify-content-between align-items-end gap-3 mb-4">
          <div>
            <h3 className="fw-bold mb-1">Available Materials</h3>
            <p className="text-muted small mb-0">
              Live hardware inventory ready for M-Pesa polepole locking.
            </p>
          </div>
          <div className="d-flex flex-wrap gap-2 align-items-center">
            <div className="input-group input-group-sm" style={{ width: 240 }}>
              <span className="input-group-text bg-white">
                <i className="bi bi-search"></i>
              </span>
              <input
                type="search"
                className="form-control"
                placeholder="Search material or store..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-outline-dark btn-sm"
              onClick={refreshCatalog}
              disabled={loadingMaterials}
            >
              <i className="bi bi-arrow-clockwise me-1"></i>
              {loadingMaterials ? 'Loading...' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* Category Filter Pills */}
        <div className="d-flex flex-wrap gap-2 mb-4">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`btn btn-sm rounded-pill px-3 ${
                selectedCategory === cat
                  ? 'btn-dark text-warning fw-semibold'
                  : 'btn-outline-secondary'
              }`}
              onClick={() => setSelectedCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        {catalogError && (
          <div className="alert alert-warning small">{catalogError}</div>
        )}

        {loadingMaterials && materials.length === 0 ? (
          <div className="text-center py-5">
            <div className="spinner-border text-warning" role="status"></div>
            <p className="text-muted mt-3">Loading materials...</p>
          </div>
        ) : filteredMaterials.length === 0 ? (
          <div className="card border-0 shadow-sm rounded-4 p-4 text-center">
            <p className="text-muted mb-2">
              No materials match your filter.
            </p>
            {(searchQuery || selectedCategory !== 'All') && (
              <div>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-dark"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedCategory('All');
                  }}
                >
                  Clear Filters
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="row g-4">
            {filteredMaterials.map((m) => {
              const badge = stockBadge(m);
              const photoUrl = resolveMediaUrl(m.photo);

              return (
                <div className="col-sm-6 col-lg-4" key={m.id}>
                  <div className="card h-100 border-0 shadow-sm rounded-4 overflow-hidden jp-card-hover">
                    {photoUrl ? (
                      <img
                        src={photoUrl}
                        alt={m.name || 'Construction material'}
                        className="card-img-top"
                        style={{
                          height: '190px',
                          width: '100%',
                          objectFit: 'cover',
                        }}
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                        }}
                      />
                    ) : (
                      <div
                        className="bg-secondary-subtle d-flex align-items-center justify-content-center text-muted"
                        style={{ height: '190px' }}
                      >
                        <i className="bi bi-box-seam fs-1"></i>
                      </div>
                    )}

                    <div className="card-body d-flex flex-column">
                      <div className="d-flex justify-content-between align-items-start gap-2 mb-1">
                        <h5 className="fw-bold mb-0">{m.name}</h5>
                        <span className="badge bg-dark text-warning jp-tabular">
                          Ksh {Number(m.unit_price).toLocaleString('en-KE')} / {m.unit}
                        </span>
                      </div>

                      <div className="text-muted small mb-2">
                        <i className="bi bi-shop me-1"></i>
                        {m.store_name || 'Partner Hardware'}
                      </div>

                      <p className="text-muted small mb-3">
                        {m.category || 'Building Material'} • {m.stock_quantity ?? 0}{' '}
                        {m.unit || 'units'} available
                      </p>

                      <div className="mt-auto d-flex justify-content-between align-items-center pt-2 border-top">
                        <span className={`badge rounded-pill ${badge.cls}`}>
                          {badge.label}
                        </span>

                        {(!user || user.role === 'BUILDER') && (
                          <button
                            type="button"
                            className="btn btn-sm btn-warning fw-semibold"
                            onClick={() => {
                              if (user?.role === 'BUILDER') {
                                setPreselectedMaterialId(String(m.id));
                                setView('portal');
                              } else {
                                openAuth('register', m.id);
                              }
                            }}
                          >
                            Lock Polepole
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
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
            © {CURRENT_YEAR} JengaPole. All rights reserved.
          </p>
        </div>
      </footer>
    </div>
  );
}
