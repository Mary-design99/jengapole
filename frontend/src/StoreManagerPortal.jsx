import { useCallback, useEffect, useState } from 'react';
import api, { extractApiError, resolveMediaUrl } from './api';

function formatKsh(amount) {
  return `Ksh ${Number(amount || 0).toLocaleString('en-KE', {
    maximumFractionDigits: 2,
  })}`;
}

function stockBadge(mat) {
  if (!mat.is_active) {
    return { label: 'Inactive', cls: 'bg-secondary-subtle text-secondary' };
  }
  if (mat.stock_status === 'OUT_OF_STOCK') {
    return { label: 'Out of Stock', cls: 'bg-danger-subtle text-danger' };
  }
  if (mat.stock_status === 'LOW_STOCK') {
    return { label: 'Low Stock', cls: 'bg-warning-subtle text-dark' };
  }
  return { label: 'In Stock', cls: 'bg-success-subtle text-success' };
}

function voucherBadgeClass(status) {
  if (status === 'ACTIVE') return 'bg-warning-subtle text-dark';
  if (status === 'REDEEMED') return 'bg-success-subtle text-success';
  return 'bg-secondary-subtle text-secondary';
}

export default function StoreManagerPortal({
  user,
  onLogout,
  onGoHome,
  onUserUpdated,
}) {
  const [materials, setMaterials] = useState([]);
  const [vouchers, setVouchers] = useState([]);
  const [locks, setLocks] = useState([]);
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [activeTab, setActiveTab] = useState('dispatch'); // 'dispatch' | 'catalog' | 'escrow'

  // PIN Verify & Dispatch state
  const [pinInput, setPinInput] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [pinPreview, setPinPreview] = useState(null);
  const [dispatchingPin, setDispatchingPin] = useState(false);
  const [voucherFilter, setVoucherFilter] = useState('ALL');
  const [voucherSearch, setVoucherSearch] = useState('');

  // Editable row prices & stock map keyed by material id
  const [edits, setEdits] = useState({});
  const [savingId, setSavingId] = useState(null);

  // Add / Edit Material Modal
  const [showMatModal, setShowMatModal] = useState(false);
  const [editingMatId, setEditingMatId] = useState(null);
  const [matName, setMatName] = useState('');
  const [matCategory, setMatCategory] = useState('Cement');
  const [matUnit, setMatUnit] = useState('Bags');
  const [matPrice, setMatPrice] = useState('820');
  const [matStock, setMatStock] = useState('200');
  const [matLowThreshold, setMatLowThreshold] = useState('25');
  const [matPhoto, setMatPhoto] = useState(null);
  const [savingMatModal, setSavingMatModal] = useState(false);

  // Profile Modal
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profFirst, setProfFirst] = useState(user?.first_name || '');
  const [profLast, setProfLast] = useState(user?.last_name || '');
  const [profPhone, setProfPhone] = useState(user?.phone_number || '');
  const [profHardware, setProfHardware] = useState(user?.hardware_name || '');
  const [savingProfile, setSavingProfile] = useState(false);

  const fetchStoreData = useCallback(async () => {
    const [matsRes, vouchersRes, locksRes, paymentsRes] = await Promise.all([
      api.get('/materials/'),
      api.get('/vouchers/').catch(() => ({ data: [] })),
      api.get('/escrow-locks/').catch(() => ({ data: [] })),
      api.get('/mpesa/history/').catch(() => ({ data: [] })),
    ]);

    const matsData = Array.isArray(matsRes.data) ? matsRes.data : [];
    const vouchersData = Array.isArray(vouchersRes.data) ? vouchersRes.data : [];
    const locksData = Array.isArray(locksRes.data) ? locksRes.data : [];
    const paymentsData = Array.isArray(paymentsRes.data) ? paymentsRes.data : [];

    setMaterials(matsData);
    setVouchers(vouchersData);
    setLocks(locksData);
    setPayments(paymentsData);

    const initialEdits = {};
    matsData.forEach((m) => {
      initialEdits[m.id] = {
        unit_price: m.unit_price,
        stock_quantity: m.stock_quantity,
      };
    });
    setEdits(initialEdits);
  }, []);

  async function reloadStoreData() {
    setLoading(true);
    setErrorMsg('');
    try {
      await fetchStoreData();
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not load Store Manager workspace data.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;

    async function init() {
      try {
        await fetchStoreData();
      } catch (err) {
        if (active) {
          setErrorMsg(extractApiError(err, 'Could not load Store Manager workspace data.'));
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    init();

    return () => {
      active = false;
    };
  }, [fetchStoreData]);

  const activeVouchers = vouchers.filter((v) => v.status === 'ACTIVE');
  const redeemedVouchers = vouchers.filter((v) => v.status === 'REDEEMED');

  const settledPayouts = redeemedVouchers.reduce((sum, v) => {
    const val =
      v.total_value !== undefined
        ? Number(v.total_value)
        : Number(v.quantity || 0) * Number(v.unit_price || 0);
    return sum + val;
  }, 0);

  const totalCustomerEscrow = locks.reduce(
    (sum, l) => sum + Number(l.escrow_value || 0),
    0
  );

  const uniqueCustomers = new Set(
    locks.map((l) => l.builder_name || l.builder).filter(Boolean)
  ).size;

  const lowStockCount = materials.filter(
    (m) => m.is_active && (m.stock_status === 'LOW_STOCK' || m.stock_status === 'OUT_OF_STOCK')
  ).length;

  async function handleVerifyPin(e, overridePin) {
    if (e) e.preventDefault();
    const code = String(overridePin || pinInput).trim();
    if (code.length !== 6 || !/^\d{6}$/.test(code)) {
      setErrorMsg('Enter a valid 6-digit Pickup PIN.');
      return;
    }

    setPinInput(code);
    setVerifyingPin(true);
    setErrorMsg('');
    setBanner('');

    try {
      const res = await api.get(`/dispatch-pin/?pin=${encodeURIComponent(code)}`);
      setPinPreview(res.data);
    } catch (err) {
      setPinPreview(null);
      setErrorMsg(extractApiError(err, `Could not find PIN ${code}.`));
    } finally {
      setVerifyingPin(false);
    }
  }

  async function handleConfirmDispatch() {
    if (!pinPreview?.pin) return;
    setDispatchingPin(true);
    setBanner('');
    setErrorMsg('');

    try {
      const res = await api.post('/dispatch-pin/', { pin: pinPreview.pin });
      setBanner(res.data?.message || `PIN ${pinPreview.pin} dispatched.`);
      setPinPreview(null);
      setPinInput('');
      await fetchStoreData();
    } catch (err) {
      setErrorMsg(extractApiError(err, `Could not dispatch PIN ${pinPreview.pin}.`));
    } finally {
      setDispatchingPin(false);
    }
  }

  function handleRowFieldChange(matId, field, value) {
    setEdits((prev) => ({
      ...prev,
      [matId]: {
        ...(prev[matId] || {}),
        [field]: value,
      },
    }));
  }

  async function handleSaveMaterialRow(mat) {
    const row = edits[mat.id] || {};
    setSavingId(mat.id);
    setBanner('');
    setErrorMsg('');

    try {
      await api.patch(`/materials/${mat.id}/`, {
        unit_price: Number(row.unit_price ?? mat.unit_price),
        stock_quantity: Number(row.stock_quantity ?? mat.stock_quantity),
      });
      setBanner(`Updated ${mat.name} price and stock.`);
      await fetchStoreData();
    } catch (err) {
      setErrorMsg(extractApiError(err, `Failed to update ${mat.name}.`));
    } finally {
      setSavingId(null);
    }
  }

  async function handleToggleActive(mat) {
    setSavingId(mat.id);
    setBanner('');
    setErrorMsg('');
    try {
      await api.patch(`/materials/${mat.id}/`, { is_active: !mat.is_active });
      setBanner(`${mat.name} is now ${!mat.is_active ? 'active' : 'archived'}.`);
      await fetchStoreData();
    } catch (err) {
      setErrorMsg(extractApiError(err, `Failed to update ${mat.name}.`));
    } finally {
      setSavingId(null);
    }
  }

  async function handleDeleteMaterial(mat) {
    setSavingId(mat.id);
    setBanner('');
    setErrorMsg('');
    try {
      await api.delete(`/materials/${mat.id}/`);
      setBanner(`${mat.name} deleted from catalog.`);
      await fetchStoreData();
    } catch (err) {
      setErrorMsg(extractApiError(err, `Could not delete ${mat.name}.`));
    } finally {
      setSavingId(null);
    }
  }

  async function handleRowPhotoUpload(matId, file) {
    if (!file) return;
    setSavingId(matId);
    setBanner('');
    setErrorMsg('');

    const formData = new FormData();
    formData.append('photo', file);

    try {
      await api.patch(`/materials/${matId}/`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setBanner('Material photo updated.');
      await fetchStoreData();
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Failed to upload material photo.'));
    } finally {
      setSavingId(null);
    }
  }

  function openAddMaterialModal() {
    setEditingMatId(null);
    setMatName('');
    setMatCategory('Cement');
    setMatUnit('Bags');
    setMatPrice('820');
    setMatStock('200');
    setMatLowThreshold('25');
    setMatPhoto(null);
    setShowMatModal(true);
  }

  function openEditMaterialModal(mat) {
    setEditingMatId(mat.id);
    setMatName(mat.name);
    setMatCategory(mat.category);
    setMatUnit(mat.unit);
    setMatPrice(String(mat.unit_price));
    setMatStock(String(mat.stock_quantity));
    setMatLowThreshold(String(mat.low_stock_threshold ?? '25'));
    setMatPhoto(null);
    setShowMatModal(true);
  }

  async function handleSaveMaterialModal(e) {
    e.preventDefault();
    setSavingMatModal(true);
    setBanner('');
    setErrorMsg('');

    const formData = new FormData();
    formData.append('name', matName.trim());
    formData.append('category', matCategory);
    formData.append('unit', matUnit);
    formData.append('unit_price', String(Number(matPrice)));
    formData.append('stock_quantity', String(Number(matStock)));
    formData.append('low_stock_threshold', String(Number(matLowThreshold)));
    if (matPhoto) {
      formData.append('photo', matPhoto);
    }

    try {
      if (editingMatId) {
        await api.patch(`/materials/${editingMatId}/`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
        setBanner('Material updated.');
      } else {
        await api.post('/materials/', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
        setBanner('New material published to catalog.');
      }
      setShowMatModal(false);
      await fetchStoreData();
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not save material.'));
    } finally {
      setSavingMatModal(false);
    }
  }

  async function handleSaveProfile(e) {
    e.preventDefault();
    setSavingProfile(true);
    setBanner('');
    setErrorMsg('');
    try {
      const res = await api.patch('/auth/me/', {
        first_name: profFirst.trim(),
        last_name: profLast.trim(),
        phone_number: profPhone.trim(),
        hardware_name: profHardware.trim(),
      });
      onUserUpdated?.(res.data);
      setShowProfileModal(false);
      setBanner('Store profile updated.');
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not update store profile.'));
    } finally {
      setSavingProfile(false);
    }
  }

  const filteredVouchers = vouchers.filter((v) => {
    const matchesStatus = voucherFilter === 'ALL' || v.status === voucherFilter;
    const q = voucherSearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      (v.pin || '').includes(q) ||
      (v.fundi_name || '').toLowerCase().includes(q) ||
      (v.customer_name || '').toLowerCase().includes(q) ||
      (v.material_name || '').toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  return (
    <div className="min-vh-100 bg-light">
      <nav className="navbar navbar-dark bg-dark px-3 px-md-4 py-3 sticky-top">
        <div className="d-flex align-items-center gap-3">
          <span className="navbar-brand fw-bold text-warning mb-0">
            <i className="bi bi-shop me-2"></i>JengaPole Store
          </span>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary text-light border-secondary"
            onClick={onGoHome}
          >
            <i className="bi bi-grid me-1"></i>Public Catalog
          </button>
        </div>
        <div className="d-flex align-items-center gap-2 gap-md-3 text-white">
          <span className="badge bg-warning text-dark">STORE MANAGER</span>
          <button
            type="button"
            className="btn btn-sm btn-link text-white text-decoration-none p-0 d-none d-sm-inline"
            onClick={() => setShowProfileModal(true)}
          >
            <i className="bi bi-person-circle me-1"></i>
            {user?.hardware_name || user?.username || user?.email}
          </button>
          <button type="button" className="btn btn-sm btn-outline-light" onClick={onLogout}>
            Sign Out
          </button>
        </div>
      </nav>

      <div className="container py-4">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-4">
          <div>
            <h3 className="fw-bold mb-0">
              {user?.hardware_name || 'Hardware Store Dispatch & Catalog'}
            </h3>
            <small className="text-muted">
              Verify 6-digit pickup PINs, inspect customer escrow, and manage stock
            </small>
          </div>
          <div className="d-flex gap-2">
            <button
              type="button"
              className="btn btn-outline-secondary"
              onClick={reloadStoreData}
              disabled={loading}
            >
              <i className="bi bi-arrow-clockwise me-1"></i>Refresh
            </button>
            <button
              type="button"
              className="btn btn-warning fw-bold"
              onClick={openAddMaterialModal}
            >
              <i className="bi bi-plus-lg me-1"></i> Add Material
            </button>
          </div>
        </div>

        {banner && (
          <div className="alert alert-success alert-dismissible fade show" role="alert">
            {banner}
            <button type="button" className="btn-close" onClick={() => setBanner('')}></button>
          </div>
        )}

        {errorMsg && (
          <div className="alert alert-danger alert-dismissible fade show" role="alert">
            {errorMsg}
            <button type="button" className="btn-close" onClick={() => setErrorMsg('')}></button>
          </div>
        )}

        {/* KPI Cards */}
        <div className="row g-3 mb-4">
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Settled Dispatches</div>
              <h4 className="fw-bold text-success mb-0 mt-1 jp-tabular">
                {formatKsh(settledPayouts)}
              </h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Customer Escrow</div>
              <h4 className="fw-bold mb-0 mt-1 jp-tabular">
                {formatKsh(totalCustomerEscrow)}
              </h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Pending PINs</div>
              <h4 className="fw-bold text-warning mb-0 mt-1 jp-tabular">
                {activeVouchers.length}
              </h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">
                Active Builders {lowStockCount > 0 ? `• ${lowStockCount} Low Stock` : ''}
              </div>
              <h4 className="fw-bold mb-0 mt-1 jp-tabular">{uniqueCustomers}</h4>
            </div>
          </div>
        </div>

        {/* Workspace Navigation Tabs */}
        <ul className="nav nav-tabs mb-4">
          <li className="nav-item">
            <button
              type="button"
              className={`nav-link fw-semibold ${activeTab === 'dispatch' ? 'active' : 'text-muted'}`}
              onClick={() => setActiveTab('dispatch')}
            >
              <i className="bi bi-shield-lock me-1"></i>
              PIN Dispatch &amp; Pickups ({activeVouchers.length})
            </button>
          </li>
          <li className="nav-item">
            <button
              type="button"
              className={`nav-link fw-semibold ${activeTab === 'catalog' ? 'active' : 'text-muted'}`}
              onClick={() => setActiveTab('catalog')}
            >
              <i className="bi bi-box-seam me-1"></i>
              Catalog &amp; Inventory ({materials.length})
              {lowStockCount > 0 && (
                <span className="badge bg-danger ms-2">{lowStockCount}</span>
              )}
            </button>
          </li>
          <li className="nav-item">
            <button
              type="button"
              className={`nav-link fw-semibold ${activeTab === 'escrow' ? 'active' : 'text-muted'}`}
              onClick={() => setActiveTab('escrow')}
            >
              <i className="bi bi-wallet2 me-1"></i>
              Escrow &amp; M-Pesa Ledger
            </button>
          </li>
        </ul>

        {/* TAB 1: DISPATCH & PICKUPS */}
        {activeTab === 'dispatch' && (
          <div className="row g-4">
            <div className="col-lg-5">
              <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4 h-100">
                <h6 className="fw-bold mb-3">
                  <i className="bi bi-shield-lock-fill text-warning me-2"></i>
                  Verify &amp; Dispatch Pickup PIN
                </h6>
                <form onSubmit={(e) => handleVerifyPin(e)}>
                  <div className="input-group mb-3">
                    <input
                      type="text"
                      className="form-control form-control-lg text-center fw-bold font-monospace jp-pin-badge"
                      maxLength={6}
                      placeholder="000000"
                      value={pinInput}
                      onChange={(e) => {
                        setPinInput(e.target.value);
                        if (pinPreview && e.target.value !== pinPreview.pin) {
                          setPinPreview(null);
                        }
                      }}
                      required
                    />
                    <button
                      type="submit"
                      className="btn btn-dark fw-semibold px-3"
                      disabled={verifyingPin}
                    >
                      {verifyingPin ? 'Checking...' : 'Verify PIN'}
                    </button>
                  </div>
                </form>

                {pinPreview && (
                  <div
                    className={`border rounded-4 p-3 mb-3 ${
                      pinPreview.can_dispatch
                        ? 'border-success bg-success-subtle'
                        : 'border-danger bg-danger-subtle'
                    }`}
                  >
                    <div className="d-flex justify-content-between align-items-center mb-2">
                      <span className="badge bg-dark text-warning font-monospace fs-6">
                        PIN {pinPreview.pin}
                      </span>
                      <span className="badge bg-light text-dark">{pinPreview.status}</span>
                    </div>
                    <div className="small mb-2">
                      <div>
                        <strong>Material:</strong> {pinPreview.material} ({pinPreview.quantity}{' '}
                        {pinPreview.unit})
                      </div>
                      <div>
                        <strong>Fundi:</strong> {pinPreview.fundi_name}
                      </div>
                      <div>
                        <strong>Builder:</strong> {pinPreview.builder_name}
                      </div>
                      <div>
                        <strong>Pickup Date:</strong> {pinPreview.pickup_date}
                      </div>
                      <div>
                        <strong>Store Stock:</strong> {pinPreview.available_store_stock}{' '}
                        {pinPreview.unit} • <strong>Est. Value:</strong>{' '}
                        {formatKsh(pinPreview.payout_estimate_ksh)}
                      </div>
                    </div>
                    {pinPreview.reason && (
                      <div className="text-danger small fw-semibold mb-2">
                        {pinPreview.reason}
                      </div>
                    )}
                    <div className="d-flex gap-2">
                      {pinPreview.can_dispatch && (
                        <button
                          type="button"
                          className="btn btn-success btn-sm fw-bold flex-grow-1"
                          disabled={dispatchingPin}
                          onClick={handleConfirmDispatch}
                        >
                          {dispatchingPin ? 'Dispatching...' : 'Confirm & Dispatch Stock'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-outline-secondary btn-sm"
                        onClick={() => setPinPreview(null)}
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                )}

                <div className="small text-muted mb-2">
                  Active PINs (click to inspect &amp; verify):
                </div>
                <div className="d-flex flex-wrap gap-2">
                  {activeVouchers.length === 0 ? (
                    <span className="small text-muted">No pending PINs right now.</span>
                  ) : (
                    activeVouchers.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        className="btn btn-sm btn-outline-dark rounded-pill"
                        onClick={() => handleVerifyPin(null, v.pin)}
                      >
                        {v.pin} • {v.quantity} {v.unit}
                      </button>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div className="col-lg-7">
              <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4 h-100">
                <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
                  <h6 className="fw-bold mb-0">
                    <i className="bi bi-truck text-primary me-2"></i>
                    Scheduled &amp; Dispatched Pickups
                  </h6>
                  <div className="d-flex gap-2">
                    <input
                      type="search"
                      className="form-control form-control-sm"
                      style={{ width: 160 }}
                      placeholder="Search PIN / Fundi..."
                      value={voucherSearch}
                      onChange={(e) => setVoucherSearch(e.target.value)}
                    />
                    <select
                      className="form-select form-select-sm"
                      style={{ width: 130 }}
                      value={voucherFilter}
                      onChange={(e) => setVoucherFilter(e.target.value)}
                    >
                      <option value="ALL">All Status</option>
                      <option value="ACTIVE">Active</option>
                      <option value="REDEEMED">Redeemed</option>
                      <option value="CANCELLED">Cancelled</option>
                    </select>
                  </div>
                </div>
                {loading ? (
                  <div className="text-muted small">Loading pickups...</div>
                ) : filteredVouchers.length === 0 ? (
                  <p className="text-muted small mb-0">No pickup vouchers match your filter.</p>
                ) : (
                  <div className="table-responsive">
                    <table className="table table-hover align-middle mb-0">
                      <thead className="table-light small">
                        <tr>
                          <th>Date</th>
                          <th>Builder</th>
                          <th>Material</th>
                          <th>Fundi</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredVouchers.map((v) => (
                          <tr key={v.id}>
                            <td className="small fw-semibold">{v.pickup_date}</td>
                            <td className="small">{v.customer_name || 'Builder'}</td>
                            <td className="small">
                              {v.material_name} ({v.quantity} {v.unit})
                            </td>
                            <td className="small">{v.fundi_name}</td>
                            <td>
                              <span className={`badge rounded-pill ${voucherBadgeClass(v.status)}`}>
                                {v.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: CATALOG & INVENTORY */}
        {activeTab === 'catalog' && (
          <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4">
            <div className="d-flex justify-content-between align-items-center mb-3">
              <h6 className="fw-bold mb-0">
                <i className="bi bi-tags-fill text-success me-2"></i>
                Store Catalog, Prices &amp; Stock
              </h6>
              <button
                type="button"
                className="btn btn-sm btn-warning fw-bold"
                onClick={openAddMaterialModal}
              >
                + Add Material
              </button>
            </div>
            {materials.length === 0 ? (
              <p className="text-muted small mb-0">
                No materials in your store catalog yet. Click <strong>Add Material</strong> to upload one.
              </p>
            ) : (
              <div className="table-responsive">
                <table className="table table-hover align-middle mb-0">
                  <thead className="table-light small">
                    <tr>
                      <th>Material</th>
                      <th>Status</th>
                      <th>Price (Ksh)</th>
                      <th>Stock</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {materials.map((m) => {
                      const rowEdit = edits[m.id] || {
                        unit_price: m.unit_price,
                        stock_quantity: m.stock_quantity,
                      };
                      const photoUrl = resolveMediaUrl(m.photo);
                      const badge = stockBadge(m);

                      return (
                        <tr key={m.id} className={!m.is_active ? 'opacity-75' : ''}>
                          <td>
                            <div className="d-flex align-items-center gap-2">
                              {photoUrl && (
                                <img
                                  src={photoUrl}
                                  alt={m.name}
                                  className="rounded-3 border"
                                  style={{ width: 44, height: 44, objectFit: 'cover' }}
                                />
                              )}
                              <div>
                                <div className="fw-semibold small">{m.name}</div>
                                <small className="text-muted">
                                  {m.category} • {m.unit}
                                </small>
                              </div>
                            </div>
                          </td>
                          <td>
                            <span className={`badge rounded-pill ${badge.cls}`}>
                              {badge.label}
                            </span>
                          </td>
                          <td style={{ maxWidth: 120 }}>
                            <input
                              type="number"
                              className="form-control form-control-sm"
                              min="1"
                              step="0.01"
                              value={rowEdit.unit_price}
                              onChange={(e) =>
                                handleRowFieldChange(m.id, 'unit_price', e.target.value)
                              }
                            />
                          </td>
                          <td style={{ maxWidth: 120 }}>
                            <input
                              type="number"
                              className="form-control form-control-sm"
                              min="0"
                              step="0.01"
                              value={rowEdit.stock_quantity}
                              onChange={(e) =>
                                handleRowFieldChange(m.id, 'stock_quantity', e.target.value)
                              }
                            />
                          </td>
                          <td>
                            <div className="d-flex flex-wrap align-items-center gap-1">
                              <button
                                type="button"
                                className="btn btn-sm btn-dark"
                                disabled={savingId === m.id}
                                onClick={() => handleSaveMaterialRow(m)}
                              >
                                {savingId === m.id ? '...' : 'Save'}
                              </button>
                              <label
                                className="btn btn-sm btn-outline-secondary mb-0"
                                title="Upload photo"
                              >
                                <i className="bi bi-camera"></i>
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="d-none"
                                  onChange={(e) =>
                                    handleRowPhotoUpload(m.id, e.target.files?.[0])
                                  }
                                />
                              </label>
                              <button
                                type="button"
                                className="btn btn-sm btn-outline-primary"
                                title="Edit details"
                                onClick={() => openEditMaterialModal(m)}
                              >
                                <i className="bi bi-pencil"></i>
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-outline-warning text-dark"
                                title={m.is_active ? 'Deactivate' : 'Activate'}
                                onClick={() => handleToggleActive(m)}
                              >
                                <i className={`bi ${m.is_active ? 'bi-eye-slash' : 'bi-eye'}`}></i>
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-outline-danger"
                                title="Delete"
                                onClick={() => handleDeleteMaterial(m)}
                              >
                                <i className="bi bi-trash"></i>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: ESCROW & M-PESA LEDGER */}
        {activeTab === 'escrow' && (
          <div className="row g-4">
            <div className="col-lg-7">
              <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4 h-100">
                <h6 className="fw-bold mb-3">Customer Material Escrow</h6>
                {locks.length === 0 ? (
                  <p className="text-muted small mb-0">No builders have locked materials yet.</p>
                ) : (
                  <div className="table-responsive">
                    <table className="table table-hover align-middle mb-0">
                      <thead className="table-light small">
                        <tr>
                          <th>Builder</th>
                          <th>Material</th>
                          <th>Paid</th>
                          <th>Collected</th>
                          <th>Remaining Escrow</th>
                        </tr>
                      </thead>
                      <tbody>
                        {locks.map((l) => (
                          <tr key={l.id}>
                            <td className="small fw-semibold">{l.builder_name}</td>
                            <td className="small">{l.material_name}</td>
                            <td className="small">
                              {l.paid_qty} {l.unit}
                            </td>
                            <td className="small">
                              {l.collected_qty} {l.unit}
                            </td>
                            <td className="small fw-bold text-success">
                              {formatKsh(l.escrow_value)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>

            <div className="col-lg-5">
              <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4 h-100">
                <h6 className="fw-bold mb-3">Incoming M-Pesa Deposits</h6>
                {payments.length === 0 ? (
                  <p className="text-muted small mb-0">No M-Pesa deposits recorded yet.</p>
                ) : (
                  <div className="list-group list-group-flush">
                    {payments.slice(0, 20).map((p) => (
                      <div
                        key={p.id}
                        className="list-group-item px-0 py-2 d-flex justify-content-between align-items-center"
                      >
                        <div>
                          <div className="fw-semibold small">
                            {p.builder_name} • {p.material_name}
                          </div>
                          <small className="text-muted">
                            {p.status} {p.mpesa_receipt_number ? `• ${p.mpesa_receipt_number}` : ''}
                          </small>
                        </div>
                        <div className="text-end">
                          <div className="fw-bold small text-success jp-tabular">
                            {formatKsh(p.amount)}
                          </div>
                          <small className="text-muted">
                            {p.units_locked} {p.unit}
                          </small>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Material Modal */}
      {showMatModal && (
        <div className="modal d-block" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog modal-dialog-centered">
            <div className="modal-content border-0 rounded-4">
              <div className="modal-header bg-dark text-white rounded-top-4">
                <h6 className="modal-title fw-bold">
                  {editingMatId ? 'Edit Material' : 'Add Store Material'}
                </h6>
                <button
                  type="button"
                  className="btn-close btn-close-white"
                  onClick={() => setShowMatModal(false)}
                ></button>
              </div>
              <form onSubmit={handleSaveMaterialModal}>
                <div className="modal-body p-4">
                  <div className="mb-3">
                    <label className="form-label small fw-semibold">Name</label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. Bamburi Nguvu Cement (50kg)"
                      value={matName}
                      onChange={(e) => setMatName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="row g-3 mb-3">
                    <div className="col-6">
                      <label className="form-label small fw-semibold">Category</label>
                      <select
                        className="form-select"
                        value={matCategory}
                        onChange={(e) => setMatCategory(e.target.value)}
                      >
                        <option value="Cement">Cement</option>
                        <option value="Walling">Walling</option>
                        <option value="Steel">Steel</option>
                        <option value="Roofing">Roofing</option>
                        <option value="Aggregates">Aggregates</option>
                        <option value="Timber">Timber</option>
                        <option value="Plumbing">Plumbing</option>
                        <option value="Electrical">Electrical</option>
                        <option value="Paint & Finishing">Paint &amp; Finishing</option>
                        <option value="Hardware & Fasteners">Hardware &amp; Fasteners</option>
                        <option value="Waterproofing">Waterproofing</option>
                      </select>
                    </div>
                    <div className="col-6">
                      <label className="form-label small fw-semibold">Unit</label>
                      <select
                        className="form-select"
                        value={matUnit}
                        onChange={(e) => setMatUnit(e.target.value)}
                      >
                        <option value="Bags">Bags</option>
                        <option value="Stones">Stones</option>
                        <option value="Bars">Bars</option>
                        <option value="Sheets">Sheets</option>
                        <option value="Tonnes">Tonnes</option>
                        <option value="Feet">Feet</option>
                        <option value="Pieces">Pieces</option>
                        <option value="Litres">Litres</option>
                        <option value="Buckets">Buckets</option>
                        <option value="Rolls">Rolls</option>
                        <option value="Boxes">Boxes</option>
                        <option value="Sq. Meters">Sq. Meters</option>
                        <option value="Metres">Metres</option>
                      </select>
                    </div>
                  </div>
                  <div className="row g-3 mb-3">
                    <div className="col-4">
                      <label className="form-label small fw-semibold">Price (Ksh)</label>
                      <input
                        type="number"
                        className="form-control"
                        min="1"
                        step="0.01"
                        value={matPrice}
                        onChange={(e) => setMatPrice(e.target.value)}
                        required
                      />
                    </div>
                    <div className="col-4">
                      <label className="form-label small fw-semibold">Stock</label>
                      <input
                        type="number"
                        className="form-control"
                        min="0"
                        step="0.01"
                        value={matStock}
                        onChange={(e) => setMatStock(e.target.value)}
                        required
                      />
                    </div>
                    <div className="col-4">
                      <label className="form-label small fw-semibold">Low Alert</label>
                      <input
                        type="number"
                        className="form-control"
                        min="0"
                        step="0.01"
                        value={matLowThreshold}
                        onChange={(e) => setMatLowThreshold(e.target.value)}
                        required
                      />
                    </div>
                  </div>
                  <div>
                    <label className="form-label small fw-semibold">
                      Photo {editingMatId ? '(optional replacement)' : ''}
                    </label>
                    <input
                      type="file"
                      className="form-control"
                      accept="image/*"
                      onChange={(e) => setMatPhoto(e.target.files?.[0] || null)}
                    />
                  </div>
                </div>
                <div className="modal-footer border-0 pt-0 px-4 pb-4">
                  <button
                    type="button"
                    className="btn btn-light"
                    onClick={() => setShowMatModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-warning fw-bold"
                    disabled={savingMatModal}
                  >
                    {savingMatModal ? 'Saving...' : editingMatId ? 'Save Changes' : 'Publish Material'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Store Profile Modal */}
      {showProfileModal && (
        <div className="modal d-block" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog modal-dialog-centered">
            <div className="modal-content border-0 rounded-4">
              <div className="modal-header bg-dark text-white rounded-top-4">
                <h6 className="modal-title fw-bold">Store Manager Profile</h6>
                <button
                  type="button"
                  className="btn-close btn-close-white"
                  onClick={() => setShowProfileModal(false)}
                ></button>
              </div>
              <form onSubmit={handleSaveProfile}>
                <div className="modal-body p-4">
                  <div className="mb-3">
                    <label className="form-label small fw-semibold">Hardware Store Name</label>
                    <input
                      type="text"
                      className="form-control"
                      value={profHardware}
                      onChange={(e) => setProfHardware(e.target.value)}
                      required
                    />
                  </div>
                  <div className="row g-2 mb-3">
                    <div className="col-6">
                      <label className="form-label small fw-semibold">First Name</label>
                      <input
                        type="text"
                        className="form-control"
                        value={profFirst}
                        onChange={(e) => setProfFirst(e.target.value)}
                      />
                    </div>
                    <div className="col-6">
                      <label className="form-label small fw-semibold">Last Name</label>
                      <input
                        type="text"
                        className="form-control"
                        value={profLast}
                        onChange={(e) => setProfLast(e.target.value)}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="form-label small fw-semibold">Phone Number</label>
                    <input
                      type="tel"
                      className="form-control"
                      placeholder="0712345678"
                      value={profPhone}
                      onChange={(e) => setProfPhone(e.target.value)}
                    />
                  </div>
                </div>
                <div className="modal-footer border-0 pt-0 px-4 pb-4">
                  <button
                    type="button"
                    className="btn btn-light"
                    onClick={() => setShowProfileModal(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-warning fw-bold" disabled={savingProfile}>
                    {savingProfile ? 'Saving...' : 'Save Profile'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
