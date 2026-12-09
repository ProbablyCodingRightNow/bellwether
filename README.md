# Bellwether

Bellwether is a read-only market terminal for a local browser tab. It uses Node.js 22+ and browser APIs. There are no npm dependencies or build steps.

## Run locally

On macOS, double-click **Bellwether.command** or run `./Bellwether.command`. To start the server without opening a browser, run `node server.mjs`. Open [Bellwether](http://127.0.0.1:4177/) and press Ctrl-C in the terminal to stop the server.

**Demo** works offline without a key. For live data, save your Massive API key in **Settings** and choose **Real-time**. Bellwether binds to `127.0.0.1` and keeps a Settings key in server memory for that session. Set `MASSIVE_API_KEY` in your shell for reuse.

## Use Bellwether

- **Options** follows the selected ticker, expiry, and settlement series. SPXW is the default when it shares an expiry with SPX. Press `/` to find a ticker, use **ATM** to center the strikes, and use the arrow keys and Enter to inspect a contract. Pin contracts in the detail drawer. Watchlists and selections are saved separately in Demo and Real-time.
- **Quotes** shows bid, ask, mid, spread, sizes, and source age in seconds. **Greeks** adds delta, gamma, theta, vega, rho, IV, and open interest. When current-session quotes are absent, Bellwether shows the previous covered session and timestamp. It shows covered Curb quotes as Curb and leaves missing quote sides blank.
- **Charts** shows the last trade and L1 NBBO above the plot. The 5- and 15-minute candles update from one-second aggregates. Charts also supports a daily interval, ticker comparisons, price returns, SMA, EMA, and RSI. Drag to pan, scroll to zoom, or use arrow keys to inspect.
- **Returns** uses split-adjusted regular-session stock and ETF closes and index closes for SPX. Short periods count trading sessions. Longer periods use the first available close on or after the cutoff.
- **IV surface** offers a heatmap and 3D view. When the live snapshot is unavailable outside the covered session, both use a single published pre-close sample date and its spot. The 3D view uses strike relative to sample spot and keeps each series and side separate. Interpolation is optional.

Live data requires the corresponding Massive entitlements. For a connection limit, free the relevant Massive connection, then use **Retry feed** in Settings. [Massive options quote documentation](https://massive.com/docs/websocket/options/quotes)

## Development

Run `node --test`. The tests use local servers and simulated market data.

`server.mjs` serves the local API and streams updates to the browser. `lib/` handles Massive REST requests and WebSocket connections, and `web/` contains the terminal UI. The original Swift prototype remains in `bellwether.swift`.
