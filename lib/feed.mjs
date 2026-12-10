import { keepQuote, marketDate, readQuote } from '../web/market.mjs';
import { easternTime, isEarlyClose } from '../web/option-sessions.mjs';

const socketOrigin = 'wss://socket.massive.com/';
export const feedMessages = {
  demo: 'Synthetic quotes · no Massive connection',
  key: 'Add your Massive key in Settings to connect.',
  connecting: 'Opening the Massive options feed.',
  waiting: 'Connected to Massive · waiting for quotes.',
  streaming: 'Massive options · real-time stream',
  disconnected: 'Massive feed disconnected · retrying.',
  entitlement: 'Massive rejected access. Check the key and real-time options bid/ask entitlement.',
  limit: 'Massive reports all account options sockets are in use. Close the other options client, wait 15s, then retry.',
  cooldown: 'Waiting for Massive to release the previous options connection.',
  subscription: 'Massive rejected the quote subscription. Check your quote access and retry in Settings.',
};

export function readStockQuote(ticker, time, seq, bp, bs, ap, as) {
  if (!Number.isFinite(time) || time <= 0) return null;
  const positive = value => Number.isFinite(value) && value > 0 ? value : null;
  const bid = positive(bp);
  const ask = positive(ap);
  return {
    ticker, bid, bidSize: bid === null ? null : positive(bs),
    ask, askSize: ask === null ? null : positive(as), time,
    seq: Number.isSafeInteger(seq) ? seq : null,
  };
}

export function readChartBar(time, open, high, low, close, volume) {
  if (!Number.isFinite(time) || ![open, high, low, close].every(price => Number.isFinite(price) && price > 0)) return null;
  return { time, open, high, low, close, volume: Number.isFinite(volume) && volume >= 0 ? volume : null };
}

export function indexChartTime(time, hours) {
  const date = marketDate(new Date(time));
  let range = hours.get(date);
  if (!range) {
    range = [easternTime(date, 9, 30), easternTime(date, isEarlyClose(date) ? 13 : 16)];
    hours.set(date, range);
  }
  return time >= range[0] && time < range[1];
}

export class Tape {
  mode = 'demo';
  key = '';
  state = 'demo';
  quotes = new Map();
  minuteUpdates = new Map();
  nbbo = new Map();
  nbboTickers = new Set();
  subscribedNbbo = new Set();
  secondSymbols = new Set();
  subscribedSeconds = new Set();
  minuteRevision = 0;
  wanted = new Set();
  subscribed = new Set();
  socket = null;
  retry = null;
  handshake = null;
  authenticated = false;
  heldSlot = false;
  retryAfter = 0;
  terminal = false;
  closing = false;
  delay = 1000;

  constructor(Socket, connectionReleaseMs, market = 'options', onQuote = () => {}, onSecond = () => {}) {
    this.Socket = Socket;
    this.connectionReleaseMs = connectionReleaseMs;
    this.market = market;
    this.onQuote = onQuote;
    this.onSecond = onSecond;
    this.channels = market === 'stocks' ? ['T', 'AM'] : market === 'indices' ? [] : ['Q'];
  }

  reset(mode, key) {
    clearTimeout(this.retry);
    clearTimeout(this.handshake);
    this.retry = this.handshake = null;
    this.mode = mode;
    this.key = key;
    this.state = mode === 'demo' ? 'demo' : key ? 'connecting' : 'key';
    this.terminal = false;
    this.authenticated = false;
    this.delay = 1000;
    this.wanted.clear();
    this.subscribed.clear();
    this.quotes.clear();
    this.nbbo.clear();
    this.nbboTickers.clear();
    this.subscribedNbbo.clear();
    this.secondSymbols.clear();
    this.subscribedSeconds.clear();
    this.onQuote();
    this.minuteUpdates.clear();
    this.closeSocket();
  }

  closeSocket() {
    if (this.socket && !this.closing) {
      this.closing = true;
      this.socket.close();
    }
  }

  update(mode, key, tickers, nbboTickers = [], secondSymbols = []) {
    if (mode !== this.mode || key !== this.key) this.reset(mode, key);
    if (mode === 'live' && key) {
      this.wanted = new Set(tickers);
      this.secondSymbols = new Set(secondSymbols);
      if (this.nbboTickers.size !== nbboTickers.length || nbboTickers.some(ticker => !this.nbboTickers.has(ticker))) {
        this.nbboTickers = new Set(nbboTickers);
        for (const ticker of this.nbbo.keys()) {
          if (!this.nbboTickers.has(ticker)) this.nbbo.delete(ticker);
        }
        this.onQuote();
      }
      for (const ticker of this.quotes.keys()) {
        if (!this.wanted.has(ticker)) this.quotes.delete(ticker);
      }
      for (const ticker of this.minuteUpdates.keys()) {
        if (!this.wanted.has(ticker)) this.minuteUpdates.delete(ticker);
      }
      if (this.authenticated) this.sync();
      else this.connect();
    }
    if (this.market === 'stocks') return {
      state: this.state, trades: [...this.quotes.values()], minutes: Object.fromEntries(this.minuteUpdates),
      nbbo: this.nbbo.get(this.nbboTickers.values().next().value) ?? null,
      nbboQuotes: [...this.nbbo.values()],
    };
    return { mode, state: this.state, message: feedMessages[this.state], quotes: [...this.quotes.values()] };
  }

  scheduleReconnect(delay) {
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, Math.max(delay, this.retryAfter - Date.now())).unref();
  }

  connect() {
    if (this.mode !== 'live' || !this.key || !this.wanted.size || this.socket || this.retry || this.terminal) return;
    if (Date.now() < this.retryAfter) {
      this.state = 'cooldown';
      this.scheduleReconnect(0);
      return;
    }
    const socket = new this.Socket(socketOrigin + this.market);
    this.socket = socket;
    this.state = 'connecting';
    this.handshake = setTimeout(() => {
      this.state = 'disconnected';
      this.closeSocket();
    }, 12_000).unref();
    socket.addEventListener('open', () => {
      if (!this.closing) this.send('auth', this.key);
    });
    socket.addEventListener('message', ({ data }) => {
      if (this.closing || typeof data !== 'string') return;
      let entries;
      try { entries = JSON.parse(data); } catch { return; }
      for (const entry of Array.isArray(entries) ? entries : [entries]) {
        if (this.closing) break;
        if (entry?.ev === 'status') this.handleStatus(entry);
        if (!this.authenticated || !this.wanted.has(entry?.sym)) continue;
        if (this.market !== 'options') {
          this.stockEvent(entry);
        } else {
          const quote = readQuote(entry);
          if (quote) {
            if (keepQuote(this.quotes, quote)) this.onQuote(quote);
            this.state = 'streaming';
          }
        }
      }
    });
    socket.addEventListener('error', () => {
      if (!this.closing) {
        this.state = 'disconnected';
        this.closeSocket();
      }
    });
    socket.addEventListener('close', () => {
      clearTimeout(this.handshake);
      this.socket = this.handshake = null;
      this.closing = this.authenticated = false;
      if (this.heldSlot) this.retryAfter = Date.now() + this.connectionReleaseMs;
      this.heldSlot = false;
      this.subscribed.clear();
      this.subscribedNbbo.clear();
      this.subscribedSeconds.clear();
      if (this.mode !== 'live' || !this.key || this.terminal) return;
      if (this.state === 'connecting' && !this.wanted.size) return;
      this.state = 'disconnected';
      this.scheduleReconnect(this.delay);
      this.delay = Math.min(this.delay * 2, 30_000);
    });
  }

  stockEvent({ ev, sym, p, t, q, s, bp, bs, ap, as, o, h, l, c, v }) {
    if (ev === 'A' && this.secondSymbols.has(sym)) {
      const bar = readChartBar(s, o, h, l, c, v);
      if (bar) {
        this.state = 'streaming';
        this.onSecond(sym, bar);
      }
    }
    if (ev === 'T' && Number.isFinite(p) && p > 0 && Number.isFinite(t) && t > 0) {
      const trade = { ticker: sym, price: p, time: t, seq: Number.isSafeInteger(q) ? q : null };
      const accepted = keepQuote(this.quotes, trade);
      this.state = 'streaming';
      if (accepted && this.nbboTickers.has(sym)) this.onQuote(undefined, sym);
    }
    if (ev === 'Q' && this.nbboTickers.has(sym)) {
      const quote = readStockQuote(sym, t, q, bp, bs, ap, as);
      if (quote) {
        this.state = 'streaming';
        if (keepQuote(this.nbbo, quote)) this.onQuote(undefined, sym);
      }
    }
    if (ev === 'AM' && Number.isFinite(s) && s > 0) {
      this.minuteUpdates.set(sym, ++this.minuteRevision);
      this.state = 'streaming';
    }
  }

  handleStatus({ status, message }) {
    const code = String(status).toLowerCase();
    const detail = code + ' ' + String(message).toLowerCase();
    if (code === 'auth_success') {
      clearTimeout(this.handshake);
      this.handshake = null;
      this.heldSlot = this.authenticated = true;
      this.state = 'waiting';
      this.delay = 1000;
      this.sync();
      return;
    }
    if (/max_connections|connection limit|too many connections|maximum.*connections/.test(detail)) {
      this.state = 'limit';
      this.retryAfter = Date.now() + this.connectionReleaseMs;
    } else if (/auth_failed|not_authorized|unauthoriz|not authoriz|entitl|permission|not permitted|invalid api key/.test(detail)) {
      this.state = 'entitlement';
    } else if (code === 'error' || code === 'failed') this.state = 'subscription';
    else return;
    this.terminal = true;
    this.authenticated = false;
    this.quotes.clear();
    this.nbbo.clear();
    this.onQuote();
    this.minuteUpdates.clear();
    this.closeSocket();
  }

  send(action, params) {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify({ action, params }));
  }

  sync() {
    const remove = [...this.subscribed].filter(ticker => !this.wanted.has(ticker));
    const add = [...this.wanted].filter(ticker => !this.subscribed.has(ticker));
    for (const [action, tickers] of [['unsubscribe', remove], ['subscribe', add]]) {
      for (let i = 0; this.channels.length && i < tickers.length; i += 100) {
        this.send(action, tickers.slice(i, i + 100).flatMap(ticker => this.channels.map(channel => channel + '.' + ticker)).join(','));
      }
    }
    this.subscribed = new Set(this.wanted);
    const removeNbbo = [...this.subscribedNbbo].filter(ticker => !this.nbboTickers.has(ticker));
    const addNbbo = [...this.nbboTickers].filter(ticker => !this.subscribedNbbo.has(ticker));
    if (removeNbbo.length) this.send('unsubscribe', removeNbbo.map(ticker => 'Q.' + ticker).join(','));
    if (addNbbo.length) this.send('subscribe', addNbbo.map(ticker => 'Q.' + ticker).join(','));
    this.subscribedNbbo = new Set(this.nbboTickers);
    const removeSeconds = [...this.subscribedSeconds].filter(ticker => !this.secondSymbols.has(ticker));
    const addSeconds = [...this.secondSymbols].filter(ticker => !this.subscribedSeconds.has(ticker));
    if (removeSeconds.length) this.send('unsubscribe', removeSeconds.map(ticker => 'A.' + ticker).join(','));
    if (addSeconds.length) {
      this.send('subscribe', addSeconds.map(ticker => 'A.' + ticker).join(','));
      this.onSecond();
    }
    this.subscribedSeconds = new Set(this.secondSymbols);
    if (!this.quotes.size && !this.minuteUpdates.size && !this.nbbo.size) this.state = 'waiting';
  }
}
