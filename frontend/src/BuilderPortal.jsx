import { useCallback, useEffect, useRef, useState } from 'react';
import api, { extractApiError } from './api';

function formatKsh(amount) {
  return `Ksh ${Number(amount || 0).toLocaleString('en-KE', {
    maximumFractionDigits: 2,
  })}`;
}

function defaultTomorrowDate() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().split('T')[0];
}

function voucherStatusClass(status) {
  if (status === 'ACTIVE') return 'bg-warning-subtle text-dark';
  if (status === 'REDEEMED') return 'bg-success-subtle text-success';
  return 'bg-secondary-subtle text-secondary';
}

function paymentStatusClass(status) {
  if (status === 'COMPLETED') return 'bg-success-subtle text-success';
  if (status === 'PENDING') return 'bg-warning-subtle text-dark';
  return 'bg-danger-subtle text-danger';
}

export default function BuilderPortal({
  user,
  onLogout,
  onGoHome,
  onUserUpdated,
  initialMaterialId = '',
  onClearInitialMaterial,
}) {
  const [locks, setLocks] = useState([]);
  const [materials, setMaterials] = useState([]);
  const [vouchers, setVouchers] = useState([]);
  const [deposits, setDeposits] = useState([]);
  const [mpesaConfig, setMpesaConfig] = useState({ simulation_mode: false, min_amount: 200 });
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // M-Pesa Top-Up modal state
  const [showMpesaModal, setShowMpesaModal] = useState(() => Boolean(initialMaterialId));
  const [mpesaMaterialId, setMpesaMaterialId] = useState(() =>
    initialMaterialId ? String(initialMaterialId) : ''
  );
  const [mpesaPhone, setMpesaPhone] = useState(user?.phone_number || '');
  const [mpesaAmount, setMpesaAmount] = useState('2000');
  const [simulateMpesa, setSimulateMpesa] = useState(false);
  const [submittingMpesa, setSubmittingMpesa] = useState(false);
  const [pendingPayment, setPendingPayment] = useState(null);
  const [checkingPaymentId, setCheckingPaymentId] = useState(null);
  const pollTimerRef = useRef(null);

  // Pickup PIN modal state
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinMaterialId, setPinMaterialId] = useState('');
  const [pinQty, setPinQty] = useState('1');
  const [pinFundi, setPinFundi] = useState('');
  const [pinDate, setPinDate] = useState(defaultTomorrowDate);
  const [submittingPin, setSubmittingPin] = useState(false);
  const [cancellingVoucherId, setCancellingVoucherId] = useState(null);
  const [copiedPin, setCopiedPin] = useState('');

  // Goal create/edit modal state
  const [showGoalModal, setShowGoalModal] = useState(false);
  const [goalMaterialId, setGoalMaterialId] = useState('');
  const [goalTargetQty, setGoalTargetQty] = useState('50');
  const [savingGoal, setSavingGoal] = useState(false);

  // Profile modal state
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profFirst, setProfFirst] = useState(user?.first_name || '');
  const [profLast, setProfLast] = useState(user?.last_name || '');
  const [profPhone, setProfPhone] = useState(user?.phone_number || '');
  const [savingProfile, setSavingProfile] = useState(false);

  const fetchAllData = useCallback(async () => {
    const [locksRes, matsRes, vouchersRes, historyRes, cfgRes] = await Promise.all([
      api.get('/escrow-locks/'),
      api.get('/materials/'),
      api.get('/vouchers/').catch(() => ({ data: [] })),
      api.get('/mpesa/history/').catch(() => ({ data: [] })),
      api.get('/mpesa/config/').catch(() => ({ data: { simulation_mode: false, min_amount: 200 } })),
    ]);

    const locksData = Array.isArray(locksRes.data) ? locksRes.data : [];
    const matsData = Array.isArray(matsRes.data) ? matsRes.data : [];
    const cfg = cfgRes.data || { simulation_mode: false, min_amount: 200 };

    setLocks(locksData);
    setMaterials(matsData);
    setVouchers(Array.isArray(vouchersRes.data) ? vouchersRes.data : []);
    setDeposits(Array.isArray(historyRes.data) ? historyRes.data : []);
    setMpesaConfig(cfg);
    if (!cfg.simulation_mode) {
      setSimulateMpesa(false);
    }

    const defaultMatId = locksData[0]?.material || matsData[0]?.id || '';
    if (defaultMatId) {
      setMpesaMaterialId((prev) => prev || String(defaultMatId));
      setPinMaterialId((prev) => prev || String(defaultMatId));
      setGoalMaterialId((prev) => prev || String(defaultMatId));
    }
  }, []);

  async function reloadBuilderData() {
    setLoading(true);
    setErrorMsg('');
    try {
      await fetchAllData();
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not load Builder escrow data.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;

    async function init() {
      try {
        await fetchAllData();
      } catch (err) {
        if (active) {
          setErrorMsg(extractApiError(err, 'Could not load Builder escrow data.'));
        }
      } finally {
        if (active) setLoading(false);
      }
      if (initialMaterialId) {
        onClearInitialMaterial?.();
      }
    }

    init();

    return () => {
      active = false;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
      }
    };
  }, [fetchAllData, initialMaterialId, onClearInitialMaterial]);

  // KPI metrics
  let lockedBalance = 0;
  let totalPaidValue = 0;
  let totalTargetValue = 0;

  locks.forEach((lock) => {
    const price = Number(lock.unit_price || 0);
    const paid = Number(lock.paid_qty || 0);
    const target = Number(lock.target_qty || 1);
    const uncollected = Number(lock.uncollected_qty ?? Math.max(0, paid - Number(lock.collected_qty || 0)));

    lockedBalance += uncollected * price;
    totalPaidValue += paid * price;
    totalTargetValue += target * price;
  });

  const activePinCount = vouchers.filter((v) => v.status === 'ACTIVE').length;
  const overallPct =
    totalTargetValue > 0
      ? Math.min(100, Math.round((totalPaidValue / totalTargetValue) * 100))
      : 0;

  const selectedMpesaMat = materials.find(
    (m) => String(m.id) === String(mpesaMaterialId)
  );
  const previewUnits =
    selectedMpesaMat && Number(selectedMpesaMat.unit_price) > 0 && Number(mpesaAmount) > 0
      ? (Math.floor((Number(mpesaAmount) / Number(selectedMpesaMat.unit_price)) * 100) / 100).toFixed(2)
      : '0.00';

  const selectedPinLock = locks.find(
    (l) => String(l.material) === String(pinMaterialId)
  );
  const availablePinUnits = selectedPinLock
    ? Math.floor(Number(selectedPinLock.uncollected_qty || 0))
    : 0;

  function stopPolling() {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  async function checkPaymentStatus(paymentId, checkDaraja = true) {
    setCheckingPaymentId(paymentId);
    try {
      const res = await api.get(
        `/mpesa/payments/${paymentId}/status/${checkDaraja ? '?check_daraja=1' : ''}`
      );
      const updated = res.data?.payment;
      if (!updated) return null;

      if (updated.status === 'COMPLETED') {
        stopPolling();
        setPendingPayment(null);
        setShowMpesaModal(false);
        setBanner(
          `M-Pesa confirmed (${updated.mpesa_receipt_number || 'OK'})! Locked ${updated.units_locked} ${updated.unit} of ${updated.material_name}.`
        );
        await fetchAllData();
      } else if (updated.status === 'FAILED') {
        stopPolling();
        setPendingPayment(null);
        setErrorMsg(updated.result_desc || 'M-Pesa payment was cancelled or failed.');
        await fetchAllData();
      } else {
        setPendingPayment(updated);
      }
      return updated;
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not verify M-Pesa payment status.'));
      return null;
    } finally {
      setCheckingPaymentId(null);
    }
  }

  function startStkPolling(payment) {
    stopPolling();
    setPendingPayment(payment);
    let attempts = 0;
    pollTimerRef.current = setInterval(async () => {
      attempts += 1;
      const updated = await checkPaymentStatus(payment.id, true);
      if (!updated || updated.status !== 'PENDING' || attempts >= 15) {
        stopPolling();
      }
    }, 4000);
  }

  async function handleMpesaSubmit(e) {
    e.preventDefault();
    setSubmittingMpesa(true);
    setBanner('');
    setErrorMsg('');

    const minAmount = mpesaConfig.min_amount || 200;
    if (Number(mpesaAmount) < minAmount) {
      setErrorMsg(`Minimum M-Pesa top-up is Ksh ${minAmount}.`);
      setSubmittingMpesa(false);
      return;
    }

    try {
      const res = await api.post('/mpesa/topup/', {
        material: Number(mpesaMaterialId),
        phone_number: mpesaPhone.trim(),
        amount: Number(mpesaAmount),
        simulate: Boolean(mpesaConfig.simulation_mode && simulateMpesa),
      });

      const payment = res.data?.payment;
      if (payment?.status === 'PENDING') {
        setBanner(res.data?.message || 'STK Push sent to your phone.');
        await fetchAllData();
        startStkPolling(payment);
      } else {
        setShowMpesaModal(false);
        setBanner(res.data?.message || 'M-Pesa top-up confirmed!');
        await fetchAllData();
      }
    } catch (err) {
      setErrorMsg(extractApiError(err, 'M-Pesa top-up failed.'));
    } finally {
      setSubmittingMpesa(false);
    }
  }

  async function handlePinSubmit(e) {
    e.preventDefault();
    setSubmittingPin(true);
    setBanner('');
    setErrorMsg('');

    const matchingLock = locks.find(
      (l) => String(l.material) === String(pinMaterialId)
    );

    if (!matchingLock) {
      setErrorMsg('No escrow lock found for this material.');
      setSubmittingPin(false);
      return;
    }

    const ready = Number(matchingLock.uncollected_qty || 0);
    const availableUnits = Math.floor(ready);
    const quantity = Number(pinQty);

    if (availableUnits < 1) {
      setErrorMsg(
        `You need at least 1 unreserved full unit to generate a PIN. Available: ${ready}.`
      );
      setSubmittingPin(false);
      return;
    }

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > availableUnits) {
      setErrorMsg(`Enter a whole number between 1 and ${availableUnits}.`);
      setSubmittingPin(false);
      return;
    }

    if (!pinFundi.trim()) {
      setErrorMsg('Please enter the authorized fundi name.');
      setSubmittingPin(false);
      return;
    }

    try {
      const res = await api.post('/vouchers/', {
        lock: matchingLock.id,
        quantity,
        fundi_name: pinFundi.trim(),
        pickup_date: pinDate,
      });

      setShowPinModal(false);
      setPinQty('1');
      setPinFundi('');
      setBanner(`Pickup PIN ${res.data?.pin || ''} generated for ${res.data?.fundi_name}.`);
      await fetchAllData();
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not generate Pickup PIN.'));
    } finally {
      setSubmittingPin(false);
    }
  }

  async function handleCancelVoucher(voucher) {
    setCancellingVoucherId(voucher.id);
    setBanner('');
    setErrorMsg('');
    try {
      await api.post(`/vouchers/${voucher.id}/cancel/`);
      setBanner(
        `PIN ${voucher.pin} cancelled. ${voucher.quantity} ${voucher.unit} returned to your available escrow.`
      );
      await fetchAllData();
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not cancel pickup PIN.'));
    } finally {
      setCancellingVoucherId(null);
    }
  }

  async function handleSaveGoal(e) {
    e.preventDefault();
    setSavingGoal(true);
    setBanner('');
    setErrorMsg('');
    try {
      await api.post('/escrow-locks/', {
        material: Number(goalMaterialId),
        target_qty: Number(goalTargetQty),
      });
      setShowGoalModal(false);
      setBanner('Material goal updated.');
      await fetchAllData();
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not save material goal.'));
    } finally {
      setSavingGoal(false);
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
      });
      onUserUpdated?.(res.data);
      if (res.data?.phone_number) {
        setMpesaPhone(res.data.phone_number);
      }
      setShowProfileModal(false);
      setBanner('Profile updated.');
    } catch (err) {
      setErrorMsg(extractApiError(err, 'Could not update profile.'));
    } finally {
      setSavingProfile(false);
    }
  }

  function handleCopyPin(pin) {
    navigator.clipboard?.writeText(pin).catch(() => {});
    setCopiedPin(pin);
    setTimeout(() => setCopiedPin(''), 1800);
  }

  return (
    <div className="min-vh-100 bg-light">
      <nav className="navbar navbar-dark bg-dark px-3 px-md-4 py-3 sticky-top">
        <div className="d-flex align-items-center gap-3">
          <span className="navbar-brand fw-bold text-warning mb-0">
            <i className="bi bi-bricks me-2"></i>JengaPole Builder
          </span>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary text-light border-secondary"
            onClick={onGoHome}
          >
            <i className="bi bi-grid me-1"></i>Catalog
          </button>
        </div>
        <div className="d-flex align-items-center gap-2 gap-md-3 text-white">
          <span className="badge bg-warning text-dark">BUILDER</span>
          <button
            type="button"
            className="btn btn-sm btn-link text-white text-decoration-none p-0 d-none d-sm-inline"
            onClick={() => setShowProfileModal(true)}
            title="Edit Profile"
          >
            <i className="bi bi-person-circle me-1"></i>
            {user?.full_name || user?.username || user?.email}
          </button>
          <button type="button" className="btn btn-sm btn-outline-light" onClick={onLogout}>
            Sign Out
          </button>
        </div>
      </nav>

      <div className="container py-4">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-4">
          <div>
            <h3 className="fw-bold mb-0">My Material Escrow</h3>
            <small className="text-muted">
              Save polepole via M-Pesa and release stock to your fundi with a 6-digit PIN
            </small>
          </div>
          <div className="d-flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-outline-dark fw-semibold"
              onClick={() => {
                setGoalTargetQty('50');
                setShowGoalModal(true);
              }}
            >
              <i className="bi bi-bullseye me-1"></i> New Goal
            </button>
            <button
              type="button"
              className="btn btn-success fw-semibold"
              onClick={() => {
                setPendingPayment(null);
                setShowMpesaModal(true);
              }}
            >
              <i className="bi bi-phone-vibrate me-1"></i> M-Pesa Top-Up
            </button>
            <button
              type="button"
              className="btn btn-warning fw-bold"
              onClick={() => setShowPinModal(true)}
            >
              <i className="bi bi-key-fill me-1"></i> Generate PIN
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

        {/* KPI Row */}
        <div className="row g-3 mb-4">
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Available Escrow</div>
              <h4 className="fw-bold text-success mb-0 mt-1 jp-tabular">
                {formatKsh(lockedBalance)}
              </h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Total Locked Value</div>
              <h4 className="fw-bold mb-0 mt-1 jp-tabular">{formatKsh(totalPaidValue)}</h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Active PINs</div>
              <h4 className="fw-bold mb-0 mt-1 jp-tabular">{activePinCount}</h4>
            </div>
          </div>
          <div className="col-6 col-lg-3">
            <div className="card border-0 shadow-sm rounded-4 p-3">
              <div className="small text-muted">Goal Progress</div>
              <h4 className="fw-bold mb-0 mt-1 jp-tabular">{overallPct}%</h4>
            </div>
          </div>
        </div>

        {/* Locked Materials Cards */}
        <div className="d-flex justify-content-between align-items-center mb-3">
          <h5 className="fw-bold mb-0">Locked Material Goals</h5>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            onClick={reloadBuilderData}
            disabled={loading}
          >
            <i className="bi bi-arrow-clockwise me-1"></i>Refresh
          </button>
        </div>

        {loading ? (
          <div className="text-muted py-4">Loading your locked materials...</div>
        ) : locks.length === 0 ? (
          <div className="card border-0 shadow-sm rounded-4 p-4 mb-4">
            <p className="text-muted mb-3">
              You haven&apos;t locked any materials yet. Set a target goal or make your first M-Pesa deposit!
            </p>
            <div className="d-flex gap-2">
              <button
                type="button"
                className="btn btn-success fw-semibold"
                onClick={() => setShowMpesaModal(true)}
              >
                Lock Your First Material
              </button>
              <button
                type="button"
                className="btn btn-outline-dark"
                onClick={() => setShowGoalModal(true)}
              >
                Set Target Goal
              </button>
            </div>
          </div>
        ) : (
          <div className="row g-3 mb-4">
            {locks.map((lock) => {
              const paid = Number(lock.paid_qty || 0);
              const collected = Number(lock.collected_qty || 0);
              const reserved = Number(lock.reserved_qty || 0);
              const ready = Number(lock.uncollected_qty ?? Math.max(0, paid - collected - reserved));
              const target = Math.max(1, Number(lock.target_qty || 1));
              const pct = Math.min(100, Math.round((paid / target) * 100));

              return (
                <div className="col-md-6" key={lock.id}>
                  <div className="card border-0 shadow-sm rounded-4 p-3 h-100">
                    <div className="d-flex justify-content-between align-items-start mb-2">
                      <div>
                        <h6 className="fw-bold mb-0">{lock.material_name}</h6>
                        <small className="text-muted">
                          {lock.store_name ? `${lock.store_name} • ` : ''}
                          {formatKsh(lock.unit_price)} / {lock.unit}
                        </small>
                      </div>
                      <span className="badge bg-success-subtle text-success rounded-pill">
                        {ready} {lock.unit} Ready
                      </span>
                    </div>

                    <div className="d-flex justify-content-between small mb-1">
                      <span className="text-muted">
                        Paid: <strong>{paid}</strong> / {target} {lock.unit}
                      </span>
                      <span className="fw-bold">{pct}%</span>
                    </div>
                    <div className="progress mb-2" style={{ height: 9 }}>
                      <div
                        className="progress-bar bg-warning"
                        style={{ width: `${pct}%` }}
                      ></div>
                    </div>

                    <div className="d-flex flex-wrap gap-3 text-muted small mb-3">
                      <span>Collected: <strong>{collected}</strong></span>
                      <span>Reserved in PINs: <strong>{reserved}</strong></span>
                      <span>Value: <strong>{formatKsh(lock.escrow_value)}</strong></span>
                    </div>

                    <div className="d-flex justify-content-between align-items-center pt-2 border-top small mt-auto">
                      <button
                        type="button"
                        className="btn btn-sm btn-link text-decoration-none text-muted p-0"
                        onClick={() => {
                          setGoalMaterialId(String(lock.material));
                          setGoalTargetQty(String(lock.target_qty));
                          setShowGoalModal(true);
                        }}
                      >
                        <i className="bi bi-pencil me-1"></i>Edit Goal
                      </button>
                      <div className="d-flex gap-2">
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-success"
                          onClick={() => {
                            setPendingPayment(null);
                            setMpesaMaterialId(String(lock.material));
                            setShowMpesaModal(true);
                          }}
                        >
                          + Top Up
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-warning fw-semibold"
                          disabled={Math.floor(ready) < 1 || submittingPin}
                          onClick={() => {
                            setPinMaterialId(String(lock.material));
                            setPinQty('1');
                            setShowPinModal(true);
                          }}
                        >
                          Get PIN
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pickup PINs & M-Pesa Deposit History */}
        <div className="row g-4">
          <div className="col-lg-7">
            <div className="card border-0 shadow-sm rounded-4 p-3 p-md-4 h-100">
              <h6 className="fw-bold mb-3">My 6-Digit Pickup PINs</h6>
              {vouchers.length === 0 ? (
                <p className="text-muted small mb-0">No pickup PINs generated yet.</p>
              ) : (
                <div className="table-responsive">
                  <table className="table table-hover align-middle mb-0">
                    <thead className="table-light small">
                      <tr>
                        <th>PIN</th>
                        <th>Material</th>
                        <th>Fundi &amp; Date</th>
                        <th>Status</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {vouchers.map((v) => (
                        <tr key={v.id}>
                          <td>
                            <div className="d-flex align-items-center gap-1">
                              <span className="badge bg-dark text-warning font-monospace fs-6 jp-pin-badge">
                                {v.pin}
                              </span>
                              <button
                                type="button"
                                className="btn btn-sm btn-link text-muted p-1"
                                title="Copy PIN"
                                onClick={() => handleCopyPin(v.pin)}
                              >
                                <i className={`bi ${copiedPin === v.pin ? 'bi-check2 text-success' : 'bi-clipboard'}`}></i>
                              </button>
                            </div>
                          </td>
                          <td className="small">
                            <strong>{v.material_name}</strong>
                            <div className="text-muted">
                              {v.quantity} {v.unit}
                            </div>
                          </td>
                          <td className="small">
                            <div>{v.fundi_name}</div>
                            <div className="text-muted">{v.pickup_date}</div>
                          </td>
                          <td>
                            <span className={`badge rounded-pill ${voucherStatusClass(v.status)}`}>
                              {v.status}
                            </span>
                          </td>
                          <td className="text-end">
                            {v.status === 'ACTIVE' && (
                              <button
                                type="button"
                                className="btn btn-sm btn-outline-danger"
                                disabled={cancellingVoucherId === v.id}
                                onClick={() => handleCancelVoucher(v)}
                              >
                                {cancellingVoucherId === v.id ? '...' : 'Cancel'}
                              </button>
                            )}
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
              <h6 className="fw-bold mb-3">M-Pesa Deposits</h6>
              {deposits.length === 0 ? (
                <p className="text-muted small mb-0">No M-Pesa deposits recorded yet.</p>
              ) : (
                <div className="list-group list-group-flush">
                  {deposits.map((tx) => (
                    <div
                      className="list-group-item px-0 py-2 d-flex justify-content-between align-items-center gap-2"
                      key={tx.id}
                    >
                      <div>
                        <div className="fw-semibold small">{tx.material_name}</div>
                        <div className="d-flex align-items-center gap-2 mt-1">
                          <span className={`badge rounded-pill ${paymentStatusClass(tx.status)}`}>
                            {tx.status}
                          </span>
                          <small className="text-muted">
                            {tx.mpesa_receipt_number || tx.phone_number}
                          </small>
                        </div>
                      </div>
                      <div className="text-end">
                        <div
                          className={`fw-bold small jp-tabular ${
                            tx.status === 'COMPLETED'
                              ? 'text-success'
                              : tx.status === 'PENDING'
                                ? 'text-warning-emphasis'
                                : 'text-danger'
                          }`}
                        >
                          {tx.status === 'COMPLETED' ? `+${formatKsh(tx.amount)}` : formatKsh(tx.amount)}
                        </div>
                        <small className="text-muted d-block">
                          {tx.status === 'COMPLETED'
                            ? `+${tx.units_locked} ${tx.unit}`
                            : tx.status === 'PENDING'
                              ? `${tx.units_locked} ${tx.unit} awaiting PIN`
                              : tx.result_desc || 'Failed'}
                        </small>
                        {tx.status === 'PENDING' && (
                          <button
                            type="button"
                            className="btn btn-link btn-sm p-0 text-decoration-none"
                            disabled={checkingPaymentId === tx.id}
                            onClick={() => checkPaymentStatus(tx.id, true)}
                          >
                            {checkingPaymentId === tx.id ? 'Checking Daraja...' : 'Verify PIN Status'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* M-Pesa Top-Up Modal */}
      {showMpesaModal && (
        <div className="modal d-block" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog modal-dialog-centered">
            <div className="modal-content border-0 rounded-4">
              <div className="modal-header bg-success text-white rounded-top-4">
                <h6 className="modal-title fw-bold">
                  <i className="bi bi-phone-vibrate me-2"></i>M-Pesa Top-Up
                </h6>
                <button
                  type="button"
                  className="btn-close btn-close-white"
                  onClick={() => {
                    stopPolling();
                    setPendingPayment(null);
                    setShowMpesaModal(false);
                  }}
                ></button>
              </div>
              {pendingPayment ? (
                <div className="modal-body p-4 text-center">
                  <div className="spinner-border text-success mb-3" role="status"></div>
                  <h6 className="fw-bold mb-2">
                    Do you want to pay {formatKsh(pendingPayment.amount)} into JengaPole Escrow?
                  </h6>
                  <p className="text-muted small mb-2">
                    Check your phone <strong>{pendingPayment.phone_number}</strong> and enter
                    your M-Pesa PIN.
                  </p>
                  <p className="text-warning-emphasis bg-warning-subtle rounded-3 p-2 small mb-3">
                    Deposit stays <strong>PENDING</strong> and will not update your escrow until
                    M-Pesa Daraja confirms your PIN.
                  </p>
                  <div className="d-flex justify-content-center gap-2">
                    <button
                      type="button"
                      className="btn btn-success btn-sm"
                      disabled={checkingPaymentId === pendingPayment.id}
                      onClick={() => checkPaymentStatus(pendingPayment.id, true)}
                    >
                      {checkingPaymentId === pendingPayment.id ? 'Checking...' : 'I Have Paid — Verify Now'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline-secondary btn-sm"
                      onClick={() => {
                        stopPolling();
                        setPendingPayment(null);
                        setShowMpesaModal(false);
                      }}
                    >
                      Close
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleMpesaSubmit}>
                  <div className="modal-body p-4">
                    <div className="mb-3">
                      <label className="form-label small fw-semibold">Material</label>
                      <select
                        className="form-select"
                        value={mpesaMaterialId}
                        onChange={(e) => setMpesaMaterialId(e.target.value)}
                        required
                      >
                        {materials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} — {m.store_name || 'Hardware'} ({formatKsh(m.unit_price)} / {m.unit})
                          </option>
                        ))}
                      </select>
                      {selectedMpesaMat?.stock_status === 'OUT_OF_STOCK' && (
                        <div className="text-danger small mt-1">
                          Note: This store currently has 0 physical stock on hand.
                        </div>
                      )}
                    </div>
                    <div className="mb-3">
                      <label className="form-label small fw-semibold">M-Pesa Phone</label>
                      <input
                        type="tel"
                        className="form-control"
                        placeholder="0712345678 or 254712345678"
                        value={mpesaPhone}
                        onChange={(e) => setMpesaPhone(e.target.value)}
                        required
                      />
                    </div>
                    <div className="mb-3">
                      <label className="form-label small fw-semibold">
                        Amount (Ksh, min {mpesaConfig.min_amount || 200})
                      </label>
                      <input
                        type="number"
                        className="form-control"
                        min={mpesaConfig.min_amount || 200}
                        step="1"
                        value={mpesaAmount}
                        onChange={(e) => setMpesaAmount(e.target.value)}
                        required
                      />
                      <div className="form-text">
                        Locks <strong>{previewUnits}</strong>{' '}
                        {selectedMpesaMat ? selectedMpesaMat.unit : 'units'}
                      </div>
                    </div>
                    <div className="alert alert-success-subtle border border-success-subtle rounded-3 py-2 px-3 small mb-3">
                      <div className="fw-semibold text-dark">
                        Do you want to pay {formatKsh(mpesaAmount || 0)} into JengaPole Escrow?
                      </div>
                      <div className="text-muted">
                        Your escrow balance will only update after you enter your M-Pesa PIN.
                      </div>
                    </div>
                    {mpesaConfig.simulation_mode && (
                      <div className="form-check">
                        <input
                          id="simCheck"
                          type="checkbox"
                          className="form-check-input"
                          checked={simulateMpesa}
                          onChange={(e) => setSimulateMpesa(e.target.checked)}
                        />
                        <label htmlFor="simCheck" className="form-check-label small text-muted">
                          Simulate instant sandbox confirmation (uncheck for live Daraja STK Push)
                        </label>
                      </div>
                    )}
                  </div>
                  <div className="modal-footer border-0 pt-0 px-4 pb-4">
                    <button
                      type="button"
                      className="btn btn-light"
                      onClick={() => setShowMpesaModal(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="btn btn-success fw-semibold"
                      disabled={submittingMpesa || materials.length === 0}
                    >
                      {submittingMpesa
                        ? 'Processing...'
                        : mpesaConfig.simulation_mode && simulateMpesa
                          ? 'Confirm Deposit'
                          : 'Send STK Push'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Generate Pickup PIN Modal */}
      {showPinModal && (
        <div className="modal d-block" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog modal-dialog-centered">
            <div className="modal-content border-0 rounded-4">
              <div className="modal-header bg-dark text-white rounded-top-4">
                <h6 className="modal-title fw-bold">Generate 6-Digit Pickup PIN</h6>
                <button
                  type="button"
                  className="btn-close btn-close-white"
                  onClick={() => setShowPinModal(false)}
                ></button>
              </div>
              <form onSubmit={handlePinSubmit}>
                <div className="modal-body p-4">
                  <div className="mb-3">
                    <label className="form-label small fw-semibold">Material</label>
                    <select
                      className="form-select"
                      value={pinMaterialId}
                      onChange={(e) => {
                        setPinMaterialId(e.target.value);
                        setPinQty('1');
                      }}
                      required
                    >
                      {locks.map((l) => (
                        <option key={l.material} value={l.material}>
                          {l.material_name} ({Math.floor(Number(l.uncollected_qty || 0))} {l.unit} ready)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="row g-3 mb-3">
                    <div className="col-6">
                      <label className="form-label small fw-semibold">
                        Quantity (max {availablePinUnits})
                      </label>
                      <input
                        type="number"
                        className="form-control"
                        min="1"
                        max={Math.max(1, availablePinUnits)}
                        step="1"
                        value={pinQty}
                        onChange={(e) => setPinQty(e.target.value)}
                        required
                      />
                    </div>
                    <div className="col-6">
                      <label className="form-label small fw-semibold">Pickup Date</label>
                      <input
                        type="date"
                        className="form-control"
                        value={pinDate}
                        onChange={(e) => setPinDate(e.target.value)}
                        required
                      />
                    </div>
                  </div>
                  <div className="mb-1">
                    <label className="form-label small fw-semibold">Authorized Fundi</label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. Fundi Peter Omondi"
                      value={pinFundi}
                      onChange={(e) => setPinFundi(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="modal-footer border-0 pt-0 px-4 pb-4">
                  <button
                    type="button"
                    className="btn btn-light"
                    onClick={() => setShowPinModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-warning fw-bold"
                    disabled={
                      submittingPin ||
                      availablePinUnits < 1 ||
                      !Number.isInteger(Number(pinQty)) ||
                      Number(pinQty) < 1 ||
                      Number(pinQty) > availablePinUnits
                    }
                  >
                    {submittingPin ? 'Generating...' : 'Generate PIN'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Set / Edit Target Goal Modal */}
      {showGoalModal && (
        <div className="modal d-block" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog modal-dialog-centered">
            <div className="modal-content border-0 rounded-4">
              <div className="modal-header bg-dark text-white rounded-top-4">
                <h6 className="modal-title fw-bold">Set Material Target Goal</h6>
                <button
                  type="button"
                  className="btn-close btn-close-white"
                  onClick={() => setShowGoalModal(false)}
                ></button>
              </div>
              <form onSubmit={handleSaveGoal}>
                <div className="modal-body p-4">
                  <div className="mb-3">
                    <label className="form-label small fw-semibold">Material</label>
                    <select
                      className="form-select"
                      value={goalMaterialId}
                      onChange={(e) => setGoalMaterialId(e.target.value)}
                      required
                    >
                      {materials.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({formatKsh(m.unit_price)} / {m.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="form-label small fw-semibold">Target Quantity</label>
                    <input
                      type="number"
                      className="form-control"
                      min="1"
                      step="0.01"
                      value={goalTargetQty}
                      onChange={(e) => setGoalTargetQty(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="modal-footer border-0 pt-0 px-4 pb-4">
                  <button
                    type="button"
                    className="btn btn-light"
                    onClick={() => setShowGoalModal(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-warning fw-bold" disabled={savingGoal}>
                    {savingGoal ? 'Saving...' : 'Save Goal'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Profile Modal */}
      {showProfileModal && (
        <div className="modal d-block" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog modal-dialog-centered">
            <div className="modal-content border-0 rounded-4">
              <div className="modal-header bg-dark text-white rounded-top-4">
                <h6 className="modal-title fw-bold">Builder Profile</h6>
                <button
                  type="button"
                  className="btn-close btn-close-white"
                  onClick={() => setShowProfileModal(false)}
                ></button>
              </div>
              <form onSubmit={handleSaveProfile}>
                <div className="modal-body p-4">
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
                    <label className="form-label small fw-semibold">Default M-Pesa Phone</label>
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
