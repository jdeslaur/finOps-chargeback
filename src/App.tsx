import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { STAGING_AVAILABLE } from './lib/buildFlavor';
import { loadConfig, saveConfig } from './lib/chargeback/config';
import type { ChargebackConfig } from './lib/chargeback/types';
import { getCriblBasePath, getCriblUser } from './lib/env';
import ReportPage from './pages/ReportPage';
import SettingsPage from './pages/SettingsPage';

export interface ConfigProps {
  config: ChargebackConfig;
  /** Persists settings (stamping who/when) and resolves with the saved copy. */
  onSave: (next: ChargebackConfig) => Promise<ChargebackConfig>;
}

function App() {
  const [config, setConfig] = useState<ChargebackConfig>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    loadConfig().then(setConfig, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const onSave = useCallback(async (next: ChargebackConfig) => {
    const user = await getCriblUser();
    const stamped: ChargebackConfig = { ...next, updatedAt: new Date().toISOString(), updatedBy: user?.username };
    await saveConfig(stamped);
    setConfig(stamped);
    return stamped;
  }, []);

  return (
    <BrowserRouter basename={getCriblBasePath()}>
      <div className="app">
        <header className="app-header">
          <div className="app-title">
            <h1>FinOps Chargeback</h1>
            {config && (
              <span className={`badge ${config.dataSource === 'demo' ? 'badge-warn' : 'badge-ok'}`}>
                {config.dataSource === 'demo' ? 'Demo data' : 'Live billing data'}
              </span>
            )}
            {STAGING_AVAILABLE && config?.dataSource === 'billingApi' && config.cloudEnv === 'staging' && (
              <span className="badge badge-warn" title="Billing API calls go to cribl-staging.cloud">Staging</span>
            )}
          </div>
          <nav className="app-nav">
            <NavLink to="/" end>Chargeback report</NavLink>
            <NavLink to="/settings">Settings</NavLink>
          </nav>
        </header>
        <main className="app-main">
          {error && <div className="alert alert-error">Could not load settings: {error}</div>}
          {!config && !error && <div className="muted">Loading…</div>}
          {config && (
            <Routes>
              <Route path="/" element={<ReportPage config={config} onSave={onSave} />} />
              <Route path="/settings" element={<SettingsPage config={config} onSave={onSave} />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          )}
        </main>
      </div>
    </BrowserRouter>
  );
}

export default App;
