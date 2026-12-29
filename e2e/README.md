# Playwright E2E

These tests use Chromium and connect to a real Go backend and Redis instance. They do not mock API or WebSocket traffic.

## Run locally

Start an isolated Redis instance:

```powershell
docker run --rm --name sharedwhiteboard-e2e-redis -p 6381:6379 redis:7-alpine
```

In another PowerShell window, start the backend:

```powershell
cd backend
$env:PORT = '8000'
$env:REDIS_HOST = '127.0.0.1'
$env:REDIS_PORT = '6381'
$env:ALLOWED_ORIGINS = 'http://127.0.0.1:5173'
go run .
```

In a third window, start Vite:

```powershell
cd frontend
$env:VITE_API_BASE_URL = 'http://127.0.0.1:8000'
$env:VITE_WS_BASE_URL = 'ws://127.0.0.1:8000'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Run the tests from the repository root:

```powershell
cd e2e
npm ci
npx playwright install chromium
npm test
```

The tests create unique public boards. The isolated Redis container can be removed by stopping its terminal process.
