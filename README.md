# JengaPole

Build Polepole • M-Pesa Material Escrow & 6-Digit Anti-Theft Fundi PIN Platform.

## Architecture

- **Backend (`backend/`)**: Django 5.2 + Django REST Framework + SimpleJWT + Safaricom Daraja STK Push & STK Query integration.
- **Frontend (`frontend/`)**: React 19 + Vite + Bootstrap 5 + Axios (with JWT auto-refresh and Vite `/api` + `/media` proxy).

## Quick Start

### 1. Backend
```bash
cd backend
cp .env.example .env
./venv/bin/pip install -r requirements.txt
./venv/bin/python manage.py migrate
./venv/bin/python manage.py runserver 8001
```

Run backend tests:
```bash
cd backend
./venv/bin/python manage.py test -v 2
```

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` and `/media` to `http://127.0.0.1:8001` (override with `VITE_BACKEND_URL` or `VITE_API_URL`).

## M-Pesa Modes

- **Sandbox Simulation (`MPESA_SIMULATION_MODE=True`)**: Allows instant simulated M-Pesa confirmations alongside live Daraja STK Push.
- **Live Daraja (`MPESA_SIMULATION_MODE=False`)**: Sends STK Push to Safaricom Daraja, receives callbacks at `/api/mpesa/callback/` (optionally secured with `MPESA_CALLBACK_SECRET`), and supports live status polling via `/api/mpesa/payments/<id>/status/?check_daraja=1`.
