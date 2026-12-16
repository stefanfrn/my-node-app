// my-node-app – Frontend für die Demos der VO "App Services"
// Läuft lokal (npm start) und auf Azure App Service (Linux, Node.js 22 LTS, Support bis 30.04.2027).

import express from "express";
import dns from "node:dns/promises";
import os from "node:os";

const app = express();

// App Service gibt den Port über die Umgebungsvariable PORT vor.
const port = process.env.PORT || 3000;

// Von App Service gesetzte Variablen (lokal leer)
const site = process.env.WEBSITE_SITE_NAME || "local";
const instance = (process.env.WEBSITE_INSTANCE_ID || os.hostname()).slice(0, 8);

// Eigene App Settings (Demo 2 – Konfiguration)
const greeting = () => process.env.GREETING ?? "Hello local";

// Pro Instanz umschaltbar, um Health Check zu demonstrieren (Demo 3)
let healthy = true;

const log = (msg, extra = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), instance, msg, ...extra }));

app.get("/", (req, res) => {
  res.send(`
    <h1>${greeting()} – v2</h1>
        <p>Deployt von FRANZ über GitHub Actions</p>
    <p>Site: <b>${site}</b> · Instance: <b>${instance}</b> · Node ${process.version}</p>
    <ul>
      <li><a href="/config">/config</a> – App Settings</li>
      <li><a href="/secret">/secret</a> – Key Vault Reference</li>
      <li><a href="/slow?ms=2000">/slow</a> – langsamer Request</li>
      <li><a href="/error">/error</a> – Exception</li>
      <li><a href="/health">/health</a> – Health Check</li>
      <li><a href="/backend">/backend</a> – Aufruf der Backend-API über VNet</li>
    </ul>`);
});

// Demo 2: App Settings kommen als Umgebungsvariablen an
app.get("/config", (req, res) => {
  res.json({
    GREETING: greeting(),
    NODE_ENV: process.env.NODE_ENV ?? null,
    ENVIRONMENT: process.env.ENVIRONMENT ?? null, // als Slot Setting markieren
    APP_VERSION: process.env.APP_VERSION ?? null, // wandert beim Swap mit
    host: process.env.WEBSITE_HOSTNAME ?? req.headers.host,
    instance,
  });
});

// Demo 2: Secret aus Key Vault – niemals den Wert ausgeben!
app.get("/secret", (req, res) => {
  const value = process.env.DB_PASSWORD;
  res.json({
    DB_PASSWORD: value ? "set" : "missing",
    // Wenn die Key Vault Reference nicht aufgelöst werden konnte, steht der Referenz-Text drin:
    resolved: value ? !value.startsWith("@Microsoft.KeyVault(") : false,
  });
});

// Demo 3: langsamer Endpoint für Live Metrics / Performance
app.get("/slow", async (req, res) => {
  const ms = Math.min(Number(req.query.ms) || 2000, 15000);
  await new Promise((r) => setTimeout(r, ms));
  log("slow request done", { ms });
  res.json({ waited: ms, instance });
});

// Demo 3: Exception für Failures-Ansicht und Alerts
app.get("/error", (req, res, next) => {
  log("about to fail");
  next(new Error("Demo exception from /error"));
});

// Demo 3: Health Check (Pfad in App Service -> Monitoring -> Health check eintragen)
app.get("/health", (req, res) => {
  if (healthy) return res.status(200).json({ status: "ok", instance });
  res.status(503).json({ status: "unhealthy", instance });
});

// Schaltet NUR die aktuelle Instanz auf unhealthy (bei Scale-out mehrfach aufrufen)
app.get("/admin/toggle-health", (req, res) => {
  healthy = !healthy;
  log("health toggled", { healthy });
  res.json({ instance, healthy });
});

// Demo 4: Backend über VNet Integration + Private Endpoint aufrufen
app.get("/backend", async (req, res) => {
  const base = process.env.BACKEND_URL;
  if (!base) return res.status(500).json({ error: "App Setting BACKEND_URL fehlt" });

  const url = new URL("/api/data", base);
  let resolvedIp = null;
  try {
    // Zeigt, ob der Name privat (10.x) oder öffentlich aufgelöst wird
    resolvedIp = (await dns.lookup(url.hostname)).address;
  } catch (e) {
    resolvedIp = `DNS error: ${e.code}`;
  }

  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const body = await r.text();
    res.status(r.ok ? 200 : 502).json({ backend: url.href, resolvedIp, status: r.status, body: tryJson(body) });
  } catch (e) {
    res.status(502).json({ backend: url.href, resolvedIp, error: e.name, message: e.message });
  }
});

function tryJson(s) {
  try { return JSON.parse(s); } catch { return s.slice(0, 300); }
}

// Fehlerbehandlung: Der Stacktrace landet in stderr -> Log stream / AppServiceConsoleLogs.
// Application Insights (Autoinstrumentation) sieht nur einen fehlgeschlagenen Request mit 500
// (Failures -> Operations, AppRequests), keine Exception, weil der Fehler hier abgefangen wird.
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message, instance });
});

app.listen(port, () => log(`my-node-app listening on ${port}`, { site }));
