import { useEffect, useState } from 'react';
import api from './api';

function formatKsh(amount) {
  return `Ksh ${Number(amount || 0).toLocaleString('en-KE')}`;
}

function resolvePhotoUrl(photo) {
  if (!photo) return '';
  return photo.startsWith('http') ? photo : `http://127.0.0.1:8001${photo}`;
}

export default function StoreManagerPortal({ user, onLogout }) {
  const [materials, setMaterials] = useState([]);
  const [vouchers, setVouchers] = useState([]);
  const [locks, setLocks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // PIN Dispatch state
  const [pinInput, setPinInput] = useState('');
  const [dispatchingPin, setDispatchingPin] = useState(false);

  // Editable row prices & stock map keyed by material id
  const [edits, setEdits] = useState({});
  const [savingId, setSavingId] = useState(null);

  // Add Material form state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('Cement');
  const [newUnit, setNewUnit] = useState('Bags');
  const [newPrice, setNewPrice] = useState('820');
  const [newStock, setNewStock] = useState('200');
  const [newPhoto, setNewPhoto] = useState(null);
  const [creatingMat, setCreatingMat] = useState(false);

  async function loadStoreData() {
    setLoading(true);
    setErrorMsg('');
    try {
      const [matsRes, vouchersRes, locksRes] = await Promise.all([
        api.get('/materials/'),
        api.get('/vouchers/').catch(() => ({ data: [] })),
        api.get('/escrow-locks/').catch(() => ({ data: [] })),
      ]);

      const matsData = Array.isArray(matsRes.data) ? matsRes.data : [];
      const vouchersData = Array.isArray(vouchersRes.data) ? vouchersRes.data : [];
      const locksData = Array.isArray(locksRes.data) ? locksRes.data : [];

      setMaterials(matsData);
      setVouchers(vouchersData);
      setLocks(locksData);

      const initialEdits = {};
      matsData.forEach((m) => {
        initialEdits[m.id] = {
          unit_price: m.unit_price,
          stock_quantity: m.stock_quantity,
        };
      });
      setEdits(initialEdits);
    } catch (err) {
      setErrorMsg(
        err.response?.data?.detail ||
          'Could not load Store Manager workspace data.'
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadStoreData();
  }, []);

  const activeVouchers = vouchers.filter((v) => v.status === 'ACTIVE');
  const redeemedVouchers = vouchers.filter((v) => v.status === 'REDEEMED');

  const settledPayouts = redeemedVouchers.reduce((sum, v) => {
    const mat = materials.find((m) => m.id === v.lock_material || m.name === v.material_name);
    const price = Number(mat?.unit_price || 0);
    return sum + Number(v.quantity || 0) * price;
  }, 0);

  const totalCustomerEscrow = locks.reduce(
    (sum, l) => sum + Number(l.escrow_value || 0),
    0
  );

  const uniqueCustomers = new Set(
    locks.map((l) => l.builder_name || l.builder).filter(Boolean)
  ).size;

  async function handleDispatchPin(e, overridePin) {
    if (e) e.preventDefault();
    const code = String(overridePin || pinInput).trim();
    if (code.length !== 6) {
      setErrorMsg('Enter a valid 6-digit Pickup PIN.');
      return;
    }

    setDispatchingPin(true);
    setBanner('');
    setErrorMsg('');

    try {
      const res = await api.post('/dispatch-pin/', { pin: code });
      setBanner(
        res.data?.message ||
          `PIN ${code} verified and materials dispatched.`
      );
      setPinInput('');
      await loadStoreData();
    } catch (err) {
      setErrorMsg(
        err.response?.data?.error ||
          err.response?.data?.detail ||
          `Could not verify PIN ${code}.`
      );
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
      await loadStoreData();
    } catch (err) {
      setErrorMsg(
        err.response?.data?.detail ||
          err.response?.data?.error ||
          `Failed to update ${mat.name}.`
      );
    } finally {
      setSavingId(null);
    }
  }

  async function handleRowPhotoUpload(matId, file) {
    if (!file) return;
    setSavingId(mat.id);
    setBanner('');
    setErrorMsg('');

    const formData = new FormData();
    formData.append('photo', file);

    try {
      await api.patch(`/materials/${matId}/`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setBanner('Material photo uploaded.');
      await loadStoreData();
    } catch (err) {
      setErrorMsg(
        err.response?.data?.detail || 'Failed to upload material photo.'
      );
    } finally {
      setSavingId(null);
    }
  }

  async function handleCreateMaterial(e) {
    e.preventDefault();
    setCreatingMat(true);
    setBanner('');
    setErrorMsg('');

    const formData = new FormData();
    formData.append('name', newName.trim());
    formData.append('category', newCategory);
    formData.append('unit', newUnit);
    formData.append('unit_price', String(Number(newPrice)));
    formData.append('stock_quantity', String(Number(newStock)));
    if (newPhoto) {
      formData.append('photo', newPhoto);
    }

    try {
      await api.post('/materials/', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setShowAddModal(false);
      setNewName('');
      setNewPhoto(null);
      setBanner('New material published to catalog.');
      await loadStoreData();
    } catch (err) {
      setErrorMsg(
        err.response?.data?.detail ||
          err.response?.data?.error ||
          'Could not publish new material.'
      );
    } finally {
      setCreatingMat(false);
    }
  }

  return (
    <div className="min-vh-100 bg-light">
      <nav className="navbar navbar-dark bg-dark px-4 py-3 sticky-top">
        <span className="navbar-brand fw-bold text-warning">
          <i className="bi bi-shop me-2"></i>JengaPole Store Manager
        </span>
        <div className="d-flex align-items-center gap-3 text-white">
          <span className="badge bg-warning text-dark">STORE_MANAGER</span>
          <span className="small d-none d-sm-inline">
            {user?.hardware_name || user?.username || user?.email}
          </span>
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
          <button
            type="button"
            className="btn btn-warning fw-bold"
            onClick={() => setShowAddModal(true)}
          >
            <i className="bi bi-plus-lg me-1"></i> Add Material
          </button>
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
              <h4 className="fw-bold text-success mb-0 mt-1">
                {formatKsh(settledPayouts)}
              </h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Customer Escrow</div>
              <h4 className="fw-bold mb-0 mt-1">
                {formatKsh(totalCustomerEscrow)}
              </h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Pending PINs</div>
              <h4 className="fw-bold text-warning mb-0 mt-1">
                {activeVouchers.length}
              </h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Active Builders</div>
              <h4 className="fw-bold mb-0 mt-1">{uniqueCustomers}</h4>
            </div>
          </div>
        </div>

        {/* PIN Terminal + Scheduled Pickups */}
        <div className="row g-4 mb-4">
          <div className="col-lg-5">
            <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4 h-100">
              <h6 className="fw-bold mb-3">
                <i className="bi bi-shield-lock-fill text-warning me-2"></i>
                6-Digit PIN Dispatch
              </h6>
              <form onSubmit={(e) => handleDispatchPin(e)}>
                <div className="input-group mb-3">
                  <input
                    type="text"
                    className="form-control form-control-lg text-center fw-bold font-monospace"
                    maxLength={6}
                    placeholder="000000"
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    required
                  />
                  <button
                    type="submit"
                    className="btn btn-dark fw-semibold px-4"
                    disabled={dispatchingPin}
                  >
                    {dispatchingPin ? 'Checking...' : 'Dispatch'}
                  </button>
                </div>
              </form>

              <div className="small text-muted mb-2">Active PINs (click to dispatch):</div>
              <div className="d-flex flex-wrap gap-2">
                {activeVouchers.length === 0 ? (
                  <span className="small text-muted">No pending PINs right now.</span>
                ) : (
                  activeVouchers.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      className="btn btn-sm btn-outline-dark rounded-pill"
                      onClick={() => handleDispatchPin(null, v.pin)}
                    >
                      {v.pin} ({v.quantity})
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="col-lg-7">
            <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4 h-100">
              <h6 className="fw-bold mb-3">
                <i className="bi bi-truck text-primary me-2"></i>
                Scheduled &amp; Dispatched Pickups
              </h6>
              {loading ? (
                <div className="text-muted small">Loading pickups...</div>
              ) : vouchers.length === 0 ? (
                <p className="text-muted small mb-0">No pickup vouchers found.</p>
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
                      {vouchers.map((v) => (
                        <tr key={v.id}>
                          <td className="small fw-semibold">{v.pickup_date}</td>
                          <td className="small">{v.customer_name || 'Builder'}</td>
                          <td className="small">
                            {v.material_name} ({v.quantity})
                          </td>
                          <td className="small">{v.fundi_name}</td>
                          <td>
                            <span
                              className={`badge rounded-pill ${
                                v.status === 'ACTIVE'
                                  ? 'bg-warning-subtle text-dark'
                                  : 'bg-success-subtle text-success'
                              }`}
                            >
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

        {/* Store Catalog, Prices, Stock & Photos */}
        <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4">
          <h6 className="fw-bold mb-3">
            <i className="bi bi-tags-fill text-success me-2"></i>
            Store Catalog, Prices &amp; Stock
          </h6>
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
                    <th>Price (Ksh)</th>
                    <th>Stock</th>
                    <th>Photo &amp; Save</th>
                  </tr>
                </thead>
                <tbody>
                  {materials.map((m) => {
                    const rowEdit = edits[m.id] || {
                      unit_price: m.unit_price,
                      stock_quantity: m.stock_quantity,
                    };
                    const photoUrl = resolvePhotoUrl(m.photo);

                    return (
                      <tr key={m.id}>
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
                        <td style={{ maxWidth: 130 }}>
                          <input
                            type="number"
                            className="form-control form-control-sm"
                            min="1"
                            value={rowEdit.unit_price}
                            onChange={(e) =>
                              handleRowFieldChange(m.id, 'unit_price', e.target.value)
                            }
                          />
                        </td>
                        <td style={{ maxWidth: 130 }}>
                          <input
                            type="number"
                            className="form-control form-control-sm"
                            min="0"
                            value={rowEdit.stock_quantity}
                            onChange={(e) =>
                              handleRowFieldChange(
                                m.id,
                                'stock_quantity',
                                e.target.value
                              )
                            }
                          />
                        </td>
                        <td>
                          <div className="d-flex align-items-center gap-2">
                            <label className="btn btn-sm btn-outline-secondary mb-0">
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
                              className="btn btn-sm btn-dark"
                              disabled={savingId === m.id}
                              onClick={() => handleSaveMaterialRow(m)}
                            >
                              {savingId === m.id ? 'Saving...' : 'Save'}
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
      </div>

      {/* Add Material Modal */}
      {showAddModal && (
        <div className="modal d-block" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog modal-dialog-centered">
            <div className="modal-content border-0 rounded-4">
              <div className="modal-header bg-dark text-white rounded-top-4">
                <h6 className="modal-title fw-bold">Add Store Material</h6>
                <button
                  type="button"
                  className="btn-close btn-close-white"
                  onClick={() => setShowAddModal(false)}
                ></button>
              </div>
              <form onSubmit={handleCreateMaterial}>
                <div className="modal-body p-4">
                  <div className="mb-3">
                    <label className="form-label small fw-semibold">Name</label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. Bamburi Nguvu Cement (50kg)"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="row g-3 mb-3">
                    <div className="col-6">
                      <label className="form-label small fw-semibold">Category</label>
                      <select
                        className="form-select"
                        value={newCategory}
                        onChange={(e) => setNewCategory(e.target.value)}
                      >
                        <option value="Cement">Cement</option>
                        <option value="Walling">Walling</option>
                        <option value="Steel">Steel</option>
                        <option value="Roofing">Roofing</option>
                        <option value="Aggregates">Aggregates</option>
                        <option value="Timber">Timber</option>
                      </select>
                    </div>
                    <div className="col-6">
                      <label className="form-label small fw-semibold">Unit</label>
                      <select
                        className="form-select"
                        value={newUnit}
                        onChange={(e) => setNewUnit(e.target.value)}
                      >
                        <option value="Bags">Bags</option>
                        <option value="Stones">Stones</option>
                        <option value="Bars">Bars</option>
                        <option value="Sheets">Sheets</option>
                        <option value="Tonnes">Tonnes</option>
                        <option value="Feet">Feet</option>
                      </select>
                    </div>
                  </div>
                  <div className="row g-3 mb-3">
                    <div className="col-6">
                      <label className="form-label small fw-semibold">Unit Price (Ksh)</label>
                      <input
                        type="number"
                        className="form-control"
                        min="1"
                        value={newPrice}
                        onChange={(e) => setNewPrice(e.target.value)}
                        required
                      />
                    </div>
                    <div className="col-6">
                      <label className="form-label small fw-semibold">Stock Level</label>
                      <input
                        type="number"
                        className="form-control"
                        min="0"
                        value={newStock}
                        onChange={(e) => setNewStock(e.target.value)}
                        required
                      />
                    </div>
                  </div>
                  <div>
                    <label className="form-label small fw-semibold">Photo</label>
                    <input
                      type="file"
                      className="form-control"
                      accept="image/*"
                      onChange={(e) => setNewPhoto(e.target.files?.[0] || null)}
                    />
                  </div>
                </div>
                <div className="modal-footer border-0 pt-0 px-4 pb-4">
                  <button
                    type="button"
                    className="btn btn-light"
                    onClick={() => setShowAddModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-warning fw-bold"
                    disabled={creatingMat}
                  >
                    {creatingMat ? 'Publishing...' : 'Publish Material'}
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
