/**
 * SplitSpend frontend — configuration.
 *
 * API_URL: the Google Apps Script Web App URL (ends in /exec).
 *   Deploy: Apps Script editor → Deploy → New deployment → Web app
 *   (Execute as: Me, Who has access: Anyone), then paste the URL below
 *   WITHOUT a trailing slash.
 *
 * Leave API_URL empty while developing locally: the app will show a setup
 * banner telling you to paste the URL here.
 */
window.APP_CONFIG = {
  APP_NAME: 'SplitSpend',
  TAGLINE: 'Spendee × Splitwise in one app',

  // ← Paste your Google Apps Script Web App URL here, e.g.
  // 'https://script.google.com/macros/s/AKfycb.../exec'
  API_URL: 'https://script.google.com/macros/s/AKfycbyKydjYaXs4yb5xjh3qTzrIQdUar3aHYL-2J3yVpxsQWcDMPtW3VfKX5rzQ2FOWcs4A/exec',

  // Real-time sync uses native WebSockets (MQTT 3.1.1 over WSS) with automatic
  // multi-broker failover so live group updates work identically on both
  // GitHub Pages and AI Studio (and across both hosts simultaneously).
  // The per-group 24-char syncSecret isolates each group's channel.
  // Set MQTT_WS_URLS to [] and MQTT_WS_URL to '' to use polling fallback only.
  MQTT_WS_URL: 'wss://broker.emqx.io:8084/mqtt',
  MQTT_WS_URLS: [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://test.mosquitto.org:8081/mqtt',
  ],
  SYNC_PREFIX: 'splitspend/v1',

  // Polling fallback interval (ms) — backs off automatically when WebSockets are connected.
  POLL_MS: 30000,
};

/** Currency picker list (matches the backend Money.CURRENCIES list). */
window.MONEY_CURRENCIES = [
  'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'CNY', 'INR', 'SGD',
  'HKD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'BGN',
  'TRY', 'RUB', 'BRL', 'MXN', 'ZAR', 'AED', 'SAR', 'THB', 'MYR', 'IDR',
  'PHP', 'VND', 'KRW', 'TWD', 'ILS', 'EGP'
];
