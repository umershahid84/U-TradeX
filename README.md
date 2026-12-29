# U-TradeX

## Professional Trading Platform

U-TradeX is a comprehensive trading platform designed for charting and paper trading with advanced features similar to TradingView.

## Market Data

Prices, charts, options chains and the Fear & Greed index come from Yahoo Finance (via `yahoo-finance2`) and CNN. Browsers cannot call Yahoo directly, so the app has a small server-side API under `/api/*` (`api/_lib/market.ts`):

- **Vercel**: the files in `api/` run as serverless functions.
- **Local dev**: `npm run dev` serves the same handlers through Vite.

If the API cannot reach Yahoo, the app keeps showing the last real price and an error; it never invents prices.

## Live data from your Moomoo account (local only, read-only)

When you run the app on your own computer (`npm run dev`) it can use your Moomoo account for real-time prices, including the **overnight** session (8 pm to 4 am ET) that Yahoo does not publish and Yahoo's delayed data. It is off by default and never part of the Vercel deployment.

1. Install **Moomoo OpenD**, start it and log in. Nothing else needs changing in OpenD: the app uses its normal API port, `11111`.
2. Copy `.env.example` to `.env.local` (it already has `MOOMOO_ENABLED=true` and port `11111`).
3. Run `npm run dev`. The terminal prints a `[moomoo] live data from OpenD at 127.0.0.1:11111 via tcp` line, and the header shows **Live · Moomoo**.

Notes:
- **No real trading, ever.** The connection can only send quote requests (connect, keep-alive, subscribe, basic quote, candles). Every trade command is refused before it is sent, and the app's orders stay paper orders. OpenD holds your login; the app never stores credentials.
- **Moomoo only (default):** quotes, the watchlist and the live price come only from Moomoo. If Moomoo cannot serve them (OpenD stopped, no quote rights) the header says **Disconnected** with the reason instead of quietly showing delayed Yahoo prices. Set `MOOMOO_ONLY=false` to allow the Yahoo fallback.
- **Live stream (push):** the stock price and the option contracts on screen are not polled: the local server subscribes to OpenD's quote and order-book pushes and streams them to the browser (`/api/stream`, Server-Sent Events), so the price, the last candle and each contract's bid / ask move the moment OpenD reports a change (limited to ten updates a second per symbol). The Options panel says **live stream** when it is on. Polling (once a second for the stock, every 3 seconds for contracts) stays as the backup if the stream stops, and is all that runs without Moomoo or on the deployed site. Subscriptions use your Moomoo quote quota (the app caps itself at 60); contracts beyond that fall back to polling. Still read-only: pushes only receive data.
- **What it covers:** US stocks and ETFs, plus the S&P 500, Dow, Nasdaq and VIX indices. The latest candles on the 1m, 5m, 15m, 30m and 1h charts also come from Moomoo and are laid over Yahoo's history. **Options** (expirations, chains with bid / ask / last / volume / open interest / IV, and the live value of contracts you hold) come from Moomoo too, for US stocks and ETFs. Older candle history, futures and the Fear & Greed index still come from Yahoo/CNN.
- **Needs quote rights:** the US quote permission on your account (LV1) and a free subscription slot per symbol and candle type (the app uses at most 60).
- **RSA encryption:** leave OpenD's RSA encryption off; the app does not use it.
- **Status:** open `http://localhost:3000/api/moomoo-status` to see whether OpenD is connected and why not.
- **Using the WebSocket port instead:** set `MOOMOO_PROTOCOL=ws`, `MOOMOO_PORT=33333` (and `MOOMOO_KEY` if you set one). OpenD's WebSocket port must be enabled in its settings first.

## Trading tools

- **Orders and Closed tabs (bottom strip):** every order and closed trade shows its date and time in New York time (closed trades show when they were bought/opened and sold/closed), and both can be filtered to Today, Week, Month, 6 months, Year or All. In Stats, every period row and every history row has a 📤 button that opens a P&L card to copy or download.
- **Stats tab (bottom strip):** win rate for today, this week, this month, this year and all time, with trades taken, trades in profit, trades in loss, profit factor and winning days, plus a history by day, week, month or year. Filter by stocks or options. Periods follow the New York calendar; a trade is one closing fill.
- **Gaps:** shaded zones between one session's close and the next open (Indicators menu, on by default). A gap stays on the chart, labelled with its size and how much has filled, until price trades back through the previous close; filled gaps turn grey. Choose the smallest size to show.
- **📐 Plan (trade plan):** in the chart toolbar. Pick long or short, then drag the entry, stop and target lines. The card shows risk, reward, reward:risk and the position size that risks your chosen percent of the account, and places a paper order with the stop and target attached. Entries below the price (long) or above it (short) wait as limit orders.
- **Large screens:** from 1700 px wide (a 1920 x 1080 monitor) the sidebar is wider (440 px) and text, buttons, tables and floating panels are larger (`src/largeScreen.css`). Smaller screens and phones are unchanged.
- **Custom indicators: Pine v4, v5 and v6.** The interpreter reads `//@version=N` and accepts 4, 5 and 6 (v6 re-evaluates a `for` loop's end each time round, as TradingView does). Besides the existing subset it now has `switch` (with or without a value), `for x in array` / `for [i, x] in array`, typed declarations (`array<float> a = ...`), arrays (`array.new_float/int/bool/string/color`, `array.new<float>()`, `array.from` and about thirty `array.*` functions, also in method style such as `a.push(x)`), and `request.security` on the chart's own timeframe. Also several statements per line, `str.*`, time functions with a time zone, `ta.correlation`, `input.timeframe/symbol/session`, and `request.security` for a longer timeframe of the same symbol, or for another symbol (SPY, VIX, HYG, a sector ETF ...): the chart loads real candles for it on request (Yahoo; `TVC:VIX` becomes `^VIX`), so even a 1D chart gets proper higher-timeframe, previous-day and market-context values; until a symbol's candles arrive it reads na. Also `timestamp()` and `syminfo.ticker`; `request.earnings`/`dividends`/`splits` have no data here and return na; plots with `display=display.status_line` are hidden. **Drawn on the chart (overlay scripts):** `table.*` (dashboards, in any of the nine positions, with merged cells), `label.*`, `line.*`, `box.*` and `bgcolor`; a script's most recent objects are kept (500 of each). Not supported yet: strategies, `request.security` for other symbols, `barcolor`, polylines and linefills, maps, matrices, and v6 `method` / `type` / `enum` / `import` (these give a clear error). v6 is stricter than this app about booleans, so a script that runs here may still need a fix on TradingView.
- **↕ Air Gap scanner (AirGap tab):** scans the Nasdaq 100, S&P 500, both, the Russell 3000, or your watchlist for symbols whose price sits in front of empty space before the next EMA cloud (5/12, 34/50, 72/89, 180/200). When price is on the far side of its own 5/12 cloud and the next cloud is far away, nothing stands in the way and that cloud's near edge is the target. A slower cloud that price is already inside, or that overlaps the edge the move starts from, counts as in the way, so such a symbol is not listed. An idea against the 34/50 cloud says so (**pullback: larger trend is up**, or **bounce: larger trend is down**) and ranks lower, and so does one whose usual daily range could not be loaded (it is asked for again every few minutes). **Top 3**, **Top 10** and **All** boards rank by room to the target (in ATRs) and how much of the day's usual range (14-day average daily range) is left; each row shows target, room in $, % and ATR, entry, stop, and whether the day's range still covers the move. **Alerts** (toast + optional sound) fire for fresh entries with at least your minimum room, and again when the target is hit; they are kept in a board for the day. The scan keeps running while you use other tabs: one full pass, then the best candidates every 30 seconds and a full pass every 10 minutes. It uses regular-session candles: a full pass reads Yahoo for every symbol (delayed; hundreds of symbols must not use up Moomoo's quote subscriptions), then the 30-second refresh of the best candidates re-reads their candles from Moomoo OpenD when it is connected (at most 25 candle subscriptions at a time, the oldest swapped out after a minute, so your live prices keep their slots); each row says "Moomoo live" or "Yahoo" and takes a minute or two for the index lists. **Candles:** 1, 2, 5, 10, 15 and 30 minutes, 1 and 4 hours, or daily (one size per scan; 1 and 2 minutes suit short lists only). **Cards:** 🖼 makes an image of one idea, the top 3, the top 10, today's alerts or the possible curls, to download, share or copy (in the tab and in the dashboard). **Lists:** the full Nasdaq 100, S&P 500 and Russell 3000 are built in (`src/utils/indexLists.json`), so no Moomoo is needed; when Moomoo is connected and has a list, that one is used. The Russell 3000 is the holdings of the iShares Russell 3000 fund, about 2,560 of the index's stocks, and can be replaced by your own list (CSV with a ticker column, or pasted tickers). `npm run update-lists` refreshes all three. With Schwab connected (alone or next to Moomoo) scans read Schwab's candles, at most 90 requests a minute because Schwab allows about 120: roughly 6 to 10 minutes for the Nasdaq 100 + S&P 500 and 30 to 60 for the Russell 3000, largest companies first; the time left is shown and the best candidates are re-read every two minutes meanwhile. Moomoo alone reads through a few candle slots and is not suited to long lists. The day's range is only fetched for symbols that actually have a gap, to keep the request count down, and the next full pass waits at least 1.5 times as long as the last one took. A rule-based screen, not a prediction or advice.
- **Air Gap dashboard (⤢ Dashboard button in the AirGap tab):** a full-screen layout: a **Markets** panel (SPY, QQQ, IWM, VIX and a breadth line: how many of the scanned stocks are up or down), list and direction chips (Nasdaq 100, S&P 500, Both, Russell 3000, Watchlist; All, Bullish, Bearish, My list), **Top 3 right now** as cards (now, stop and target, ATR left, risk, gap, how far price is from the entry to the target, and a one-line reason), **Today's alerts** with entry and target counts and each entry's live status (running in profit, % of the room used), and the ranked table (Top 10 or all), and **Possible 5/12 curl**: symbols whose 5 and 12 EMA are about to cross (the 5 EMA sits on the wrong side of the 12 EMA, has turned toward it within the last five candles and is within one ATR and closing; the trend before it must have had a real gap, so a flat tape does not count). Each row says curling up or down, the gap in ATRs and roughly how many candles until they cross; **∿ Curl sound** plays a soft double beep when a symbol newly curls (off by default; it only sounds on live data). The AirGap tab has the same list under **Curl**. It is an early warning that fails more often than a close through the cloud. The Full, Focus and Table buttons switch which panels show. **Panels are draggable and resizable**: drag a panel by its title, resize from its bottom-right corner; panels snap to a 12-column grid, never overlap and float up to fill gaps. Each layout remembers its own arrangement; 🔓/🔒 locks it and ↺ Reset layout restores the default. On a narrow screen the panels stack instead. Click any symbol to open its chart; Esc closes it. When a scan raises many alerts at once only the first three are toasted, followed by one summary; every alert is on the board.
- **The Air Gap scan keeps going:** with the dashboard closed, on any view, and through a page reload (a refresh, or a tab the browser put to sleep): the tab remembers it was scanning and what it had found. When the data source stops answering, the scan says so and tries again every 30 seconds. It stops with **Stop**, or when the tab is closed; a sleeping computer or phone pauses it.
- **The page stays as you left it:** the app no longer reloads by itself. A missed answer from the data bridge is ignored (three in a row count as away), and when the bridge comes back only the prices load again. Trades, stop / target levels, the watchlist and price alerts from another device appear by themselves; for other settings a small message offers **Refresh**. After a refresh the chart keeps its symbol, candle size, range and extended-hours choice.
- **Draggable workspace (whole app, computers):** the screen is four panels on a 12-column grid: **Chart**, **Positions · Orders · Stats**, the **sidebar** (Watchlist, Scanner, AirGap, …) and **Quick trade**. Drag a panel by the grip bar at its top and resize it from its bottom-right corner; panels snap to the grid, never overlap and float up to fill gaps, and the chart redraws to its new size. **▦ Layout** in the top bar picks an arrangement (Standard, Chart focus, Wide sidebar; each remembers its own positions), locks the arrangement (hides the grip bars) or resets it to the default. Phones keep the stacked layout with the bottom tab bar.
- **Chart on phones:** the chart always gets more than half of the screen height, with its price and time scales in full. Sessions, closing read, futures and data source are under **Details ▾**. Swipe up or down over the chart to scroll the page, sideways to move through time; the corner button opens it full screen.
- **Phones:** the bottom bar slides left and right: Chart, **Positions** (with the number of open positions), Trade, Options, Watchlist, Scanner, Heat map, Air Gaps, Gatekeeper, Backtest, Bots, Sentiment, Congress. Positions is a screen of its own: every open position, option, closed trade and order as a card with large buttons to sell part or all (closing a whole position asks first), buy more, set take profit / stop loss, cancel an order, and make the **P&L card** to copy, download or share.
- **Left menu (computers):** a vertical menu down the left side. A **Chart** group holds the chart tools that used to be buttons over the chart (Indicators, Alerts, Style, Trade plan, Auto plan, Congress marks, Fibonacci; the open ones are highlighted); saved Pine/JS scripts are in the Indicators panel under **My indicators**. A **Views** group replaces the tab bar of the sidebar panel: Watchlist, Scanner, Air Gaps (with today's alert count), Bots, Trade, Options, Sentiment and Congress, plus a shortcut to the Air Gap dashboard. Picking an item switches the sidebar panel to that view (its grip bar shows the name). The ◀ button folds it to icons only (remembered). Phones keep the bottom tab bar.
- **Chart tools:** Indicators, Alerts, Style, Trade plan, Auto plan, Politicians' trades and Fibonacci (on a phone they stay as the Tools menu and buttons over the chart; on a computer they are in the left menu). The header and top bars are tighter on desktop and the Volume / RSI / MACD panels are shorter and can be folded by clicking their title, so the price chart gets more height.
- **🧭 Auto plan:** in the chart toolbar (needs ~60 candles including today, so use 5m to 15m). Reads the 5/12 and 34/50 EMA clouds and draws an entry, stop, cheat exit and two targets, with a card of seven rule checks (break, cloud stack, room, reward:risk, volume, VWAP, time window), an "elevator" of every level in price order, and the **air gap** (the space price must cross between entry and target 1). **GEX levels** (call wall, put wall, gamma flip, net gamma) are *estimated* from open interest in the next four expirations, assuming dealers are long calls and short puts; they are not exchange data and need an option chain for the symbol. **Ghosts** redraw earlier days' breaks of the same cloud in the same direction, faintly, from today's entry (use 5D). Clean / Air gap / Full views and per-layer switches. The Auto plan, Plan and Alpha Signals panels can be dragged by their title bar (double-click it to put the panel back); the position is remembered. It is a rule-based reading of the chart, not a prediction; placing it sends a **paper** order only.
- **⚡ 0DTE (Options tab):** the best out-of-the-money calls and puts that expire *today*, rated on spread, delta and breakeven (no time-to-expiry term, which makes no sense on the day). Only for names with daily expiries (SPY, QQQ, ...); others say there is nothing expiring today. Refreshes every 30 seconds (every 3 with Moomoo). These contracts can lose most of their value within hours; the rating is not a prediction.
- **🏛 Congress tab and chart markers (local only):** trades members of Congress have disclosed, from Alpha Vantage's `CONGRESS_TRADES`. Put `ALPHAVANTAGE_API_KEY=...` in `.env.local` (free key at alphavantage.co; never paste it in chat or commit it) and restart `npm run dev`. Alpha Vantage's free tier is small, so each symbol is fetched once and cached in `.cache/politicians/` for a day (↻ forces a refresh, at most every 10 minutes); the tab shows how many calls the app made today. The tab searches by **ticker**, by **politician** (type a name; the list of members is one call, saved for 30 days), or both (a politician's trades narrowed to that ticker); filters: buys / sells, House / Senate. “My watchlist” shows saved data (“Fetch 5 more” spends up to five calls). **🏛 Politicians** in the chart toolbar marks disclosed buys and sells on the candles. The route exists only in the local dev server, so the deployed site says it is local-only. Caveats: trades are filed up to 45 days late, amounts are only ranges, “Spouse” and “Dependent” are not the member's own trades. Public record, not a signal. There is no “latest trades across everything” feed on the free tier; Alpha Vantage needs a symbol.
- **📡 Scanner:** pre-market, after-hours and overnight gap up / gap down, volume surges and day movers across a built-in list of liquid stocks and ETFs (`api/_lib/universe.ts`, edit it freely) plus your watchlist. Live with Moomoo (see below), delayed from Yahoo otherwise. Click a row to chart it.
- **Late-day chip:** from 2 pm ET the header shows which way the last hour is leaning (price, volume and VWAP), and the closing read after 4 pm. It is a **proxy**, clearly labelled: it is *not* the NYSE / Nasdaq closing-auction (MOC) imbalance, which needs a paid exchange feed this app does not have.
- **🤖 Bots:** an opening-range-breakout strategy you can backtest on the last ~59 days of 5-minute bars, watch live for alerts, and optionally let trade the **paper** account (once a day per symbol, ignoring stale signals). Backtests only replay the past and use simple fills; they do not predict results. An SPX 0DTE bot is not included: there is no historical options data to test it honestly.

## Features

### 📊 Advanced Charting
- **Real-time Market Data**: Live price updates and candlestick charts
- **Multiple Timeframes**: 1m, 2m, 5m, 10m, 15m, 30m, 1h, 4h, D, W, M, 1Q, 1Y
- **Time Range Selection**: 1D, 5D, 1M, 3M, 6M, YTD, 1Y, 5Y, MAX
- **After-Hours Trading**: Toggle extended hours data (pre-market & post-market)
- **The newest trade wins outside regular hours (Schwab):** Schwab's reply holds several last prices and can keep an old one (a pre-market trade in the evening). The app compares their times, shows the newest, and labels it with the session it was made in. The extended-hours one must also be near the current bid and ask, and for the open chart the one-minute candles check the price: one that stays more than 1% away from them is replaced. This runs in the data bridge, so it needs the current bridge download: **Update bridge** shows in the top bar, on the phone too, while an older one is running. A new download takes over from a bridge that is still running.
- **BID/ASK Display**: Real-time bid and ask prices with spread calculation
- **Professional UI**: Dark theme with modern, clean design

### 📈 Technical Indicators
- **Ripster EMA Cloud**: 5, 8, 9, and 13 period EMAs
- **Moving Averages**: SMA 20 and SMA 50
- **VWAP**: Volume Weighted Average Price
- **Bollinger Bands**: Upper, middle, and lower bands with 2σ deviation
- **Customizable**: Individual toggle for each indicator
- **No Label Stacking**: Fixed indicator management system
- **PineScript Support Framework**: Extensible architecture for custom indicators

### 🎨 Drawing & Analysis Tools
- **Drawing Tools Panel**: Interactive drawing tools interface
- **Fibonacci Retracement**: Automatic calculation with standard levels (23.6%, 38.2%, 50%, 61.8%, 78.6%)
- **Color-Coded Levels**: Easy visual identification
- **Clear All Function**: Remove all drawings at once
- **Framework Ready**: Extensible for trend lines, horizontal lines, and rectangles

### 💰 Paper Trading
- **$100,000 Default Balance**: Start with virtual cash
- **Market & Limit Orders**: Full order type support
- **Real-time Position Tracking**: Monitor P&L automatically
- **Reset Functionality**: Start over anytime with fresh balance

### 🎯 Risk Management
- **Take Profit (TP)**: Set automatic profit targets
- **Stop Loss (SL)**: Protect against losses
- **On-Chart Controls**: Easy adjustment of TP/SL levels
- **Position-based**: Individual TP/SL per position

### 🎪 Options Trading
- **Call & Put Options**: Full options trading support
- **Realistic Strike Intervals**: Smart strike generation based on stock price
- **Multiple Expirations**: 4-week expiration cycle
- **Options Chain Display**: Strike, premium, bid/ask, volume, and open interest
- **Improved Pricing**: Realistic premium calculation with intrinsic and time value
- **Contract Tracking**: Monitor all option positions

### 🎨 Fear & Greed Indicator
- **Market Sentiment**: Real-time fear/greed index (0-100)
- **Trading Signals**: STRONG BUY, BUY, HOLD, SELL, STRONG SELL
- **Overbought/Oversold Detection**: RSI-based analysis
- **Auto-adjustment**: Updates automatically per ticker

### 💼 Portfolio Management
- **Account Summary**: Balance, total value, P&L tracking
- **Position Management**: View all open positions
- **Order History**: Track all executed orders
- **Options Portfolio**: Separate tracking for options contracts

## Prerequisites

Before you begin, ensure you have the following installed on your computer:

### Required Software

1. **Node.js** (version 18.0.0 or higher)
   - Download from: https://nodejs.org/
   - Verify installation: `node --version`
   - Includes npm (Node Package Manager)

2. **Git** (for cloning the repository)
   - Download from: https://git-scm.com/
   - Verify installation: `git --version`

3. **A Modern Web Browser**
   - Chrome (recommended)
   - Firefox
   - Safari
   - Edge

### System Requirements

- **Operating System**: Windows 10/11, macOS 10.15+, or Linux
- **RAM**: Minimum 4GB (8GB recommended)
- **Disk Space**: 500MB free space
- **Internet Connection**: Required for initial setup

## Getting Started

### Step 1: Clone the Repository

```bash
# Using HTTPS
git clone https://github.com/umershahid84/U-TradeX.git

# Or using SSH
git clone git@github.com:umershahid84/U-TradeX.git

# Navigate to the project directory
cd U-TradeX
```

### Step 2: Install Dependencies

```bash
# Install all required npm packages
npm install
```

This will install:
- React 18
- TypeScript
- Vite
- Lightweight Charts
- All other dependencies listed in package.json

**Note**: Installation may take 2-5 minutes depending on your internet speed.

### Step 3: Run the Application

#### Development Mode (Recommended for local use)

```bash
# Start the development server
npm run dev
```

The application will open automatically at `http://localhost:3000`

If it doesn't open automatically, manually navigate to:
- Local: http://localhost:3000/
- Network: Use the network address shown in the terminal to access from other devices on your network

**Development mode features**:
- Hot Module Replacement (instant updates when you save files)
- Detailed error messages
- React DevTools support

#### Production Build

```bash
# Build for production
npm run build

# Preview the production build
npm run preview
```

The production build will be created in the `dist/` folder.

### Step 4: Start Trading!

Once the application is running:
1. The default ticker is **AAPL** (Apple Inc.)
2. You start with **$100,000** in paper trading money
3. All data is saved in your browser's localStorage

### Usage

#### Quick Start Guide

1. **Search for a Stock**
   - Type a stock symbol in the search bar (e.g., AAPL, TSLA, MSFT, GOOGL)
   - Press Enter or click the search button 🔍
   - The chart will update with the new ticker

2. **Select Timeframe and Range**
   - Click any timeframe button: 1m, 2m, 5m, 10m, 15m, 30m, 1h, 4h, D, W, M, 1Q, 1Y
   - Choose a time range: 1D, 5D, 1M, 3M, 6M, YTD, 1Y, 5Y, MAX
   - Toggle "After Hours" to include pre-market and post-market data
   - Indicators will automatically recalculate

3. **View Technical Indicators**
   - Click "📊 Show Indicators" button to open indicator panel
   - Individual toggles for each indicator:
     - **EMAs**: 5, 8, 9, 13 period exponential moving averages
     - **SMAs**: 20, 50 period simple moving averages
     - **VWAP**: Volume Weighted Average Price
     - **Bollinger Bands**: Upper, middle, and lower bands
   - Indicators properly remove when unchecked (no more label stacking!)

4. **Use Drawing Tools**
   - Pick a tool under **Draw** in the left menu (on phones, the strip above the chart), then click twice or press and drag
   - Click a drawing to move, resize, restyle, lock, copy or delete it
   - See *Drawing tools and cursor* below for everything it does

5. **View BID/ASK Prices**
   - Located at the top of the chart
   - Shows real-time BID price (red)
   - Shows real-time ASK price (green)
   - Spread calculated as 0.05% of current price

6. **Place Orders**
   - **Market Order**: Executes immediately at current price
     - Select BUY or SELL
     - Enter quantity (number of shares)
     - Click "Place BUY Order" or "Place SELL Order"
   - **Limit Order**: Executes when price reaches your target
     - Click "Limit" button
     - Enter quantity and limit price
     - Click "Place BUY Order" or "Place SELL Order"

7. **Set Take Profit / Stop Loss**
   - Select a position from the dropdown
   - Enter Take Profit price (sells automatically when price goes up)
   - Enter Stop Loss price (sells automatically when price goes down)
   - Click "Set TP/SL"

8. **Trade Options**
   - Choose CALL (bullish) or PUT (bearish)
   - Select expiration date from available dates
   - Browse the options chain showing strikes, premiums, and volume
   - Click on an option to select it
   - Enter number of contracts
   - Click "Buy CALL Option" or "Buy PUT Option"
   - **Note**: Strike prices are now generated with realistic intervals based on stock price

9. **Monitor Your Portfolio**
   - **Left Panel**: View your portfolio
     - Cash balance
     - Total value
     - Profit/Loss (P&L)
     - All positions
     - Order history
   - **Reset Account**: Click "Reset Account" to start over with $100,000

#### Understanding the Interface

**Top Navigation Bar**:
- **Left**: U-TradeX logo and tagline
- **Center**: Search box for stock symbols
- **Right**: Timeframe and range selectors

**Main Chart Area**:
- **Header**: Shows ticker symbol and current price
- **Chart**: Candlestick chart with indicators
- **Controls**: Toggle indicators on/off

**Right Panel**:
- **Fear & Greed Indicator**: Market sentiment and trading signals
- **Place Order**: Buy/sell stocks
- **Take Profit/Stop Loss**: Risk management
- **Options Trading**: Call and put options

#### Fear & Greed Indicator Explained

The indicator shows market sentiment from 0 (Extreme Fear) to 100 (Extreme Greed):

- **0-20 (Extreme Fear)**: 📉 OVERSOLD - Signal: STRONG BUY
- **21-40 (Fear)**: Signal: BUY
- **41-60 (Neutral)**: ➡️ NORMAL - Signal: HOLD
- **61-80 (Greed)**: Signal: SELL
- **81-100 (Extreme Greed)**: 📈 OVERBOUGHT - Signal: STRONG SELL

The indicator combines:
- RSI (Relative Strength Index)
- Price vs Moving Averages
- Trend strength
- Volume analysis

## Troubleshooting

### Common Issues and Solutions

#### Issue: "npm: command not found"
**Solution**: Node.js is not installed or not in your PATH
1. Download and install Node.js from https://nodejs.org/
2. Restart your terminal/command prompt
3. Verify installation: `node --version` and `npm --version`

#### Issue: "Module not found" errors
**Solution**: Dependencies not installed
```bash
# Delete node_modules and package-lock.json
rm -rf node_modules package-lock.json

# Reinstall dependencies
npm install
```

#### Issue: Port 3000 is already in use
**Solution**: Another application is using port 3000
```bash
# Option 1: Stop the other application using port 3000

# Option 2: Use a different port
# Edit vite.config.ts and change the port number
```

#### Issue: Application loads but shows blank screen
**Solution**: Clear browser cache and refresh
1. Open browser DevTools (F12)
2. Right-click the refresh button
3. Select "Empty Cache and Hard Reload"
4. Or use Incognito/Private mode

#### Issue: Chart not displaying
**Solution**: 
1. Check browser console for errors (F12)
2. Ensure you have a stable internet connection
3. Try a different browser
4. Clear localStorage: `localStorage.clear()` in browser console

#### Issue: "EACCES" permission errors during npm install
**Solution**: 
```bash
# On macOS/Linux, use sudo (not recommended for production)
sudo npm install

# Better solution: Fix npm permissions
# Follow guide: https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally
```

#### Issue: TypeScript errors during build
**Solution**: Ensure you have the correct Node.js version
```bash
# Check Node version (should be 18.0.0 or higher)
node --version

# Update Node.js if needed
```

### Browser Compatibility

| Browser | Version | Status |
|---------|---------|--------|
| Chrome | 90+ | ✅ Fully Supported |
| Firefox | 88+ | ✅ Fully Supported |
| Safari | 14+ | ✅ Fully Supported |
| Edge | 90+ | ✅ Fully Supported |

### Getting Help

If you encounter issues not listed here:
1. Check the browser console for error messages (F12)
2. Review the terminal output for error details
3. Create an issue on GitHub with:
   - Your operating system
   - Node.js version (`node --version`)
   - Error message or screenshot
   - Steps to reproduce the issue

## Performance Tips

1. **Close unused browser tabs** to free up memory
2. **Use Chrome** for best performance
3. **Disable browser extensions** if experiencing slowdowns
4. **Use production build** for better performance:
   ```bash
   npm run build
   npm run preview
   ```

## Data Storage

All your paper trading data is stored locally in your browser:
- **Account balance**: Saved automatically
- **Positions**: Persist across sessions
- **Orders**: Stored in order history
- **Settings**: Remember your preferences

**To reset everything**:
1. Click "Reset Account" button in the portfolio
2. Or clear browser localStorage manually

**Important**: Data is stored per browser. If you switch browsers or clear browser data, your paper trading history will be lost.

## Technology Stack

- **React 18**: Modern UI framework
- **TypeScript**: Type-safe development
- **Vite**: Lightning-fast build tool
- **Lightweight Charts**: TradingView's charting library
- **CSS3**: Professional styling and animations

## Deployment

### Deploy to Production

#### Option 1: Vercel (Recommended)
1. Install Vercel CLI:
   ```bash
   npm install -g vercel
   ```
2. Deploy:
   ```bash
   npm run build
   vercel --prod
   ```

#### Option 2: Netlify
1. Install Netlify CLI:
   ```bash
   npm install -g netlify-cli
   ```
2. Deploy:
   ```bash
   npm run build
   netlify deploy --prod --dir=dist
   ```

#### Option 3: GitHub Pages
1. Install gh-pages:
   ```bash
   npm install --save-dev gh-pages
   ```
2. Add to package.json:
   ```json
   "homepage": "https://yourusername.github.io/U-TradeX",
   "scripts": {
     "predeploy": "npm run build",
     "deploy": "gh-pages -d dist"
   }
   ```
3. Deploy:
   ```bash
   npm run deploy
   ```

#### Option 4: Self-Hosting
1. Build the application:
   ```bash
   npm run build
   ```
2. Copy the `dist/` folder to your web server
3. Configure your web server to serve the files
4. Point your domain to the server

### Environment Variables (Optional)

Create a `.env` file in the root directory for configuration:
```env
VITE_APP_NAME=U-TradeX
VITE_DEFAULT_BALANCE=100000
# Add API keys for future real market data integration
# VITE_ALPHA_VANTAGE_KEY=your_api_key_here
```

## Advanced Configuration

### Customizing Default Settings

Edit the following files to customize behavior:

**Default Paper Trading Balance** (`src/hooks/usePaperTrading.ts`):
```typescript
const DEFAULT_BALANCE = 100000; // Change this value
```

**Update Frequency** (`src/services/marketData.ts`):
```typescript
const interval = setInterval(() => {
  // Updates every 1000ms (1 second)
  // Change to 500 for faster updates or 2000 for slower
}, 1000);
```

**Chart Colors** (`src/components/TradingChart.tsx`):
```typescript
upColor: '#26a69a',    // Green for up candles
downColor: '#ef5350',  // Red for down candles
```

**Fear & Greed Thresholds** (`src/utils/indicators.ts`):
```typescript
// Adjust the score ranges
if (score <= 20) level = 'extreme fear';      // Change threshold
else if (score <= 40) level = 'fear';
// ... etc
```

## Project Structure

```
src/
├── components/          # React components
│   ├── TradingChart.tsx    # Main charting component
│   ├── TradingPanel.tsx    # Order placement
│   ├── Portfolio.tsx       # Account management
│   ├── FearGreedIndicator.tsx
│   ├── TPSLPanel.tsx       # Take profit/stop loss
│   ├── OptionsPanel.tsx    # Options trading
│   └── Navbar.tsx          # Navigation and controls
├── hooks/              # Custom React hooks
│   └── usePaperTrading.ts  # Paper trading logic
├── services/           # Business logic
│   └── marketData.ts       # Market data service
├── utils/              # Utility functions
│   └── indicators.ts       # Technical indicators
├── types/              # TypeScript definitions
│   └── index.ts            # Type definitions
├── App.tsx             # Main application
└── main.tsx            # Entry point
```

## Features in Detail

### Paper Trading System
- Persistent storage using localStorage
- Realistic order execution simulation
- Position tracking with average price calculation
- Real-time P&L updates based on live prices

### Fear & Greed Algorithm
The indicator calculates market sentiment using:
- **RSI (Relative Strength Index)**: Measures momentum
- **Price vs Moving Averages**: Trend strength
- **Volume Analysis**: Market participation
- **Composite Score**: 0-100 scale with 5 levels

### Unlimited Indicators
The platform is designed to support unlimited custom indicators:
- Modular indicator system
- Easy addition of new indicators
- No performance degradation
- PineScript-style syntax support (framework ready)

## Roadmap

### Planned Features
- [ ] Real market data integration (Alpha Vantage, Polygon.io)
- [ ] Full PineScript compiler and interpreter
- [ ] User-created indicator library
- [ ] Advanced order types (trailing stop, OCO)
- [ ] Multi-chart layouts
- [x] Drawing tools (trend lines, fibonacci, etc.)
- [ ] Backtesting engine
- [ ] Strategy automation
- [ ] Custom alerts and notifications
- [ ] Export trading history

## Contributing

This is a personal trading platform project. Contributions, issues, and feature requests are welcome!

### Development Guidelines

#### Setting Up for Development

1. Fork the repository
2. Clone your fork:
   ```bash
   git clone https://github.com/YOUR_USERNAME/U-TradeX.git
   cd U-TradeX
   ```
3. Install dependencies:
   ```bash
   npm install
   ```
4. Create a new branch:
   ```bash
   git checkout -b feature/your-feature-name
   ```
5. Make your changes and test thoroughly
6. Commit your changes:
   ```bash
   git add .
   git commit -m "Add: your feature description"
   ```
7. Push to your fork:
   ```bash
   git push origin feature/your-feature-name
   ```
8. Open a Pull Request

#### Code Style

- **TypeScript**: Use strict typing, avoid `any` when possible
- **Components**: Functional components with hooks
- **Naming**: 
  - Components: PascalCase (e.g., `TradingChart.tsx`)
  - Files: camelCase or PascalCase
  - Variables: camelCase
- **CSS**: Use component-specific CSS files (e.g., `TradingChart.css`)

#### Testing Your Changes

```bash
# Start dev server
npm run dev

# Build to check for errors
npm run build

# Test the production build
npm run preview
```

#### Project Scripts

```bash
npm run dev        # Start development server (with hot reload)
npm run build      # Build for production (creates dist/ folder)
npm run preview    # Preview production build locally
```

### Adding New Features

#### Adding a New Indicator

1. Add indicator calculation to `src/utils/indicators.ts`:
   ```typescript
   export const calculateYourIndicator = (data: number[]) => {
     // Your calculation logic
     return result;
   };
   ```

2. Update `src/components/TradingChart.tsx`:
   ```typescript
   // Calculate indicator
   const yourIndicator = calculateYourIndicator(closes);
   
   // Add series to chart
   const series = chartRef.current.addSeries(LineSeries, {
     color: '#yourcolor',
     lineWidth: 2,
     title: 'Your Indicator',
   });
   
   // Set data
   series.setData(yourIndicator.map((value, i) => ({
     time: (data[i].time / 1000) as Time,
     value: value,
   })));
   ```

#### Adding a New Order Type

1. Update types in `src/types/index.ts`:
   ```typescript
   export interface Order {
     // ... existing fields
     type: 'market' | 'limit' | 'your_new_type';
   }
   ```

2. Update order execution logic in `src/hooks/usePaperTrading.ts`

3. Update UI in `src/components/TradingPanel.tsx`

### Understanding the Codebase

**Key Files**:
- `src/App.tsx`: Main application logic, state management
- `src/components/TradingChart.tsx`: Chart rendering, indicators
- `src/hooks/usePaperTrading.ts`: Paper trading logic, order execution
- `src/services/marketData.ts`: Market data simulation
- `src/utils/indicators.ts`: Technical indicator calculations

**Data Flow**:
1. User interacts with UI (Navbar, TradingPanel)
2. State updates in App.tsx
3. MarketDataService generates/updates prices
4. TradingChart displays data with indicators
5. usePaperTrading manages account state
6. Portfolio shows updated positions/P&L

### Reporting Issues

When reporting bugs, please include:
1. **Environment**:
   - OS (Windows/Mac/Linux)
   - Browser and version
   - Node.js version (`node --version`)
2. **Steps to reproduce**
3. **Expected behavior**
4. **Actual behavior**
5. **Screenshots** (if applicable)
6. **Console errors** (F12 → Console tab)

## License

ISC

## Disclaimer

This is a paper trading platform for educational and simulation purposes only. No real money is involved. Always do your own research before making real investment decisions.

## Quick Reference

### Command Cheat Sheet

```bash
# Setup
git clone https://github.com/umershahid84/U-TradeX.git
cd U-TradeX
npm install

# Development
npm run dev              # Start dev server (http://localhost:3000)
npm run build           # Build for production
npm run preview         # Preview production build

# Troubleshooting
rm -rf node_modules package-lock.json
npm install             # Clean install
```

### Keyboard Shortcuts (Browser)

- **F12**: Open Developer Tools
- **Ctrl/Cmd + Shift + R**: Hard refresh (clear cache)
- **Ctrl/Cmd + Plus/Minus**: Zoom in/out
- **F5**: Refresh page

### Default Settings

| Setting | Value |
|---------|-------|
| Starting Balance | $100,000 |
| Default Ticker | AAPL |
| Default Timeframe | 5m |
| Default Range | 1d |
| Price Update Frequency | 1 second |
| Indicators | Enabled by default |

### File Locations

| What | Where |
|------|-------|
| Source Code | `src/` |
| Components | `src/components/` |
| Trading Logic | `src/hooks/usePaperTrading.ts` |
| Indicators | `src/utils/indicators.ts` |
| Market Data | `src/services/marketData.ts` |
| Configuration | `vite.config.ts`, `tsconfig.json` |
| Build Output | `dist/` (after `npm run build`) |

### Resources

- **Node.js**: https://nodejs.org/
- **React Documentation**: https://react.dev/
- **TypeScript**: https://www.typescriptlang.org/
- **Vite Guide**: https://vitejs.dev/guide/
- **Lightweight Charts**: https://tradingview.github.io/lightweight-charts/
- **GitHub Repository**: https://github.com/umershahid84/U-TradeX

## FAQ

**Q: Is this connected to real market data?**
A: No, currently it uses simulated data. Real market data integration is planned for future releases.

**Q: Can I lose real money?**
A: No, this is a paper trading platform. All money is virtual.

**Q: How do I save my progress?**
A: Everything is automatically saved in your browser's localStorage.

**Q: Can I use this on mobile?**
A: Yes, the interface is responsive and works on mobile browsers.

**Q: How do I add real market data?**
A: You can integrate APIs like Alpha Vantage or Polygon.io by modifying `src/services/marketData.ts`.

**Q: Can I customize the indicators?**
A: Yes, you can modify indicator calculations in `src/utils/indicators.ts`.

**Q: How do I reset my account?**
A: Click the "Reset Account" button in the Portfolio panel.

**Q: Does it support cryptocurrency?**
A: Currently no, but you can extend it to support crypto by modifying the market data service.

**Q: Can I export my trading history?**
A: Not currently, but this is on the roadmap for future releases.

**Q: Why is my balance not $100,000?**
A: If you've placed trades, your balance will reflect those transactions. Click "Reset Account" to start fresh.

---

## Support

For questions, issues, or feature requests:
- **GitHub Issues**: https://github.com/umershahid84/U-TradeX/issues
- **Discussions**: https://github.com/umershahid84/U-TradeX/discussions

## Changelog

See [IMPLEMENTATION.md](IMPLEMENTATION.md) for detailed implementation notes.

---

Made with ❤️ for traders who want to practice without risk.

**Happy Paper Trading! 📈💰**


## Live market data

Browsers cannot call Yahoo Finance directly, so prices are served by serverless
functions in `api/` (`/api/chart`, `/api/quote`, `/api/options`) built on
[yahoo-finance2](https://github.com/gadicc/yahoo-finance2). The same code
(`api/_lib/market.ts`) runs on Vercel in production and inside `npm run dev`
locally, so there is nothing extra to start.

```bash
npm install
npm run dev
```

Deploy by importing the repo into Vercel (Vite preset); no environment variables are needed for a single-user copy with Yahoo data. For accounts, see [docs/HOSTING.md](docs/HOSTING.md).

## Online version with accounts (optional)

The app can be put on Vercel with sign-in: every user has their own paper account, settings and saved backtests (Supabase), and brings their
own prices through a small data bridge on their own computer (their Schwab developer app or Moomoo). Schwab keys never leave that computer. A phone reads the same prices from that computer through Tailscale (**Data > Data bridge > Use it on your phone**; steps in docs/HOSTING.md).
Setup guide: [docs/HOSTING.md](docs/HOSTING.md). Without the two Supabase settings the app runs as before, without accounts.

- `local/bridge.ts`: the data bridge (`--start`, `--stop`, `--code` run it in the background; `local/bridgeControl.ts` also starts it with Windows); `npm run build` packs it into `dist/bridge/` · `local/apiRouter.ts`: the `/api` it shares with `npm run dev`
- `local/tailscale.ts`: switches phone access on and off with the computer's own Tailscale program · `src/cloud/PhoneAccess.tsx`: the switch and QR code
- `src/cloud/`: sign-in, saving to the account, pairing · `supabase/schema.sql`: tables and access rules

## Look and text size

**Display** (top right) switches the whole app between **dark** and **light**, sets the text to Normal, Large or Largest, and holds the
panel arrangements. The chart follows the theme; *Style* can still give it its own background. The left menu is grouped into Market,
Strategies, Insight, Chart tools and Draw; click a heading to fold a group, or *Menu* to show icons only. All colours live in
`src/theme.css`.

## How the paper account behaves

- Fills use the live price; a resting limit order fills at its limit or better. Bid and ask are shown only when the data source sends them.
- Opening a short sets aside twice its value, so shorts cannot be stacked without limit. Closing one is always allowed.
- Options settle by themselves at the closing price on expiry day. US market holidays and 1 pm early closes are taken into account.
- Take profit and stop loss work on shares and on option contracts, and levels on the wrong side of the price are refused. They are checked
  while the app is open in a browser.
- Signals (opening-range bot, Air Gaps, Alpha signals) act on finished candles only.

## Backtest, Draw menu and draggable panels

- **Backtest** (left menu → Views): replays the Air Gap entry or the 5/12 curl over ~3 months of Yahoo 5-minute candles (regular hours), with min room, stop/target in ATRs (or cloud edge / next cloud), side and trend filters and a per-trade cost. Shows win/stop/target rates, average result after costs, profit factor, drawdown, an equity curve, first-half vs second-half and a **control** (the opposite side with the same stop and target). It is a short in-sample window: it cannot prove an edge.
- **My indicators** is a left-menu item too.
- The Indicators panel, My indicators editor, Alerts and Chart style windows can be dragged by their grip bar (position is remembered). Saving a script closes its window and stores it immediately.
- The Positions panel shrinks to its header when folded with the ▾ arrow, and the panels below move up.

### Drawing tools and cursor
- **Heat map** (left menu, or the bottom bar on phones): every S&P 500 company as a tile, grouped into the 11 sectors, sized by company size and coloured by its move, from the same live Moomoo or Schwab quotes as the scanner (every 20 seconds, 30 on phones; Yahoo, where it is used, is delayed and refreshes once a minute). Click a sector to enlarge it and a stock to open its chart; **List** sorts by move, **Full screen** shows all companies at once and has **Copy / Download** (an image of the map, sector or list you are looking at), and outside regular hours **Since close** shows the extended-hours move. A sector's move is the average of its companies weighted by size, not an ETF's price. Sectors and sizes are in `src/utils/sectors.json` (`npm run update-lists` refreshes them).
- **Score in the top bar:** the open symbol's technical score (0 to 100, from RSI, moving averages and volume of the chart you have open), so it changes with the price, symbol and timeframe. CNN's market-wide Fear & Greed Index stays in the Sentiment tab.
- **Draw** in the left menu (a strip beside the chart on phones and in full screen): Trend line, Horizontal line, Vertical line, Rectangle, Fib retracement and **Measure** (price, percent, bars and time; the next click clears it). Click twice, or press and drag; the drawing is shown while you make it. **Shift** keeps a trend line level, **Esc** cancels.
- **Adjust:** click a drawing to select it. Drag it to move it, drag an end or corner to resize it. The bar over the chart sets the colour, thickness, line style, extension and exact price (horizontal line), and locks, copies or deletes it; right-click has the last three too. **Del** deletes, **Ctrl+Z / Ctrl+Y** undo and redo (also Clear all).
- **Magnet** (on by default) snaps to a candle's open, high, low or close when you are close to it; hold **Ctrl** to switch it for one point.
- Drawings are kept per symbol in the browser (and in your account on the hosted site) and stay at the same time and price on every timeframe. For a point outside the loaded candles its place is worked out from the trading calendar, so it can be a few candles off around half days or missing candles.
- The indicator list starts in the chart's top left corner (under the Ripster trend badge while that shows).
- **Cursor:** the cross moves freely, a strip over the chart shows open, high, low, close, change and volume of the candle under it, and the Volume, RSI and MACD panels show the same candles as the chart and carry the vertical line. Your zoom and scroll now stay put when a new candle arrives; **Fit** (by the price scale) shows everything again.
- Code: `src/utils/drawings.ts` (storage, time mapping), `src/plugins/userDrawings.ts` (painting, hit test), `src/components/drawingController.ts` (mouse, touch, keys), `DrawingBar.tsx`, `ChartReadout.tsx`.

### Side menu (update)
- The side menu groups (Chart, Drawing, Views) fold up and remember it. **Auto Fibonacci** moved into the Indicators panel.
- Pine: `request.security` periods newer than the loaded candles (today's day, this week) are built from the chart's own candles, so Daily pivots no longer come out `NaN`; script history is fetched from Yahoo and retried if it fails.
- The legend (indicator list) sits at the top of the chart now that the toolbar is hidden.

- Positions and Options rows: **Sell ▾** sells 25%, 50% or 75% (the quantity is shown), **Sell all** closes the whole position, and **Buy ▾** adds more at the current price (a quantity, or +25/50/100% of the current size) to dollar-cost average; the average price updates.
- **Moomoo-only, no Yahoo at all:** with `MOOMOO_ONLY` on (the default) the local server never contacts Yahoo. Every chart (1m to quarterly) comes from OpenD: the latest ~1000 candles of each size, and for longer ranges the older part by date from OpenD's history-candle request (this uses your account's history quota; if it is refused the chart shows what it has and says so). Candle labels (start or end of the candle) are worked out from the data. If OpenD cannot serve a chart the header says Disconnected with the reason. Things that only came from Yahoo (Fear & Greed, futures context, indices like the VIX) show as unavailable. The Air Gap scan and Backtest read candles through OpenD's limited slots, so they cover far fewer symbols and a shorter history (about 12 trading days of 5-minute candles). Set `MOOMOO_ONLY=false` to allow Yahoo again.
- **Options → 🧭 By horizon:** pick CALL or PUT yourself, then a holding period: Weekly (3–10 days), Swing (10–30), Monthly (30–60), Long-term (60–180) or LEAPS (180+; deep in the money, delta about 0.80, stock replacement); the 0DTE chip opens the 0DTE view. Each horizon ranks contracts on liquidity, closeness to the delta that suits it, break-even and time value lost per day (weights differ by horizon), and shows time value as a share of the price, decay per day, break-even price and the most you can lose. It ranks how cheaply a contract gives you the exposure; it does not say which way the stock will go.
- The **Chart** panel is fixed in the layout: it cannot be dragged (a position saved earlier is ignored) but can still be made smaller or bigger from its bottom-right corner; the other panels remain draggable.

## Desktop app (U-TradeX.exe)
`npm run app` opens the platform in its own window (no terminal, no browser tab). `npm run app:exe` builds a single **`release/U-TradeX.exe`** (run it on Windows, in the project folder, after `npm install`). Double-click it: it starts the platform's local server (the same one `npm run dev` runs, including the Moomoo connection from `.env.local`) with Electron's built-in Node and shows it in a window; closing the window stops the server. The .exe has to sit inside the project folder (or in `release/` there) because the platform runs from the project's files; if it cannot find them it asks you to choose the folder once. If the platform is already running (`npm run dev`) the .exe just opens it. `Start-U-TradeX.bat` is a no-install alternative: double-click it to start the server and open your browser.
- **Seconds timeframes (1s, 5s, 10s, 15s, 30s):** neither Moomoo nor Yahoo offers second candles, so these are built in the app from the live price (Moomoo's push stream, or the 1-second poll without Moomoo), starting when you pick the timeframe: no history and no volume, and the chart fills in as time passes. Before this they showed 1-minute candles under a seconds label. The header says "Candles: built from the live price". An indicator that needs 200 candles (a 200 EMA) needs about 50 minutes of 15s candles to warm up.
- **Air Gap scanner update (after reading airgapscanner.com):** the public page only names the parts (Top 3, Top 10, All setups with filters and sorting, risk and R/R, ATR left, a 5/12 curl panel, today's alerts that start at 9:25 AM ET, a 30-second refresh) and says it ranks by "how much room they have, how much risk they carry and whether the bigger chart and the market agree"; it does not publish its formulas. Ours now: the table has **Entry, Stop (with the risk %), R/R and a Strength column** and **click-to-sort headers**, plus **state chips** (All, Entry, Running, Forming); the ranking multiplies in **reward:risk** (0.8x to 1.2x) and **market agreement** (longs favoured when 55% or more of the scanned stocks are up, shorts when 55% or more are down; the Markets panel says which); **⏰ Alerts from 9:25 ET** (on by default) keeps alerts to weekdays 9:25 to 16:00 ET. Not built: sectors and rotation, and a "wind" column (the page does not say what it is).

## Who is opening the platform (visitor log)
When you share the local server through a tunnel or port forward, the terminal prints one line for each new visitor (address + browser), for example `[visitor] EXTERNAL 203.0.113.9 · Safari on iPhone · through a tunnel/proxy`, labelled `LOCAL` (opened on this computer), `LAN`, `ME` or `EXTERNAL`. Behind a tunnel (Visual Studio or VS Code "forward a port", ngrok, Cloudflare) every request reaches the server from 127.0.0.1 and the visitor's real address is in `X-Forwarded-For`; that header is only believed when the request really comes from this computer, otherwise the connection's own address is used. Every page load is also written as one JSON line to `data/visitors.log` (time, who, ip, path and the forwarded headers: X-Forwarded-For/Proto/Host, Host, Origin, Referer, User-Agent, Accept-Language, browser hints; never cookies or Authorization). `http://localhost:3000/__visitors`, opened on this computer, lists everyone seen since the server started (refused for tunnel visitors). To label your own traffic when you open the tunnel link yourself, put your public IP in `.env.local` as `MY_PUBLIC_IP=1.2.3.4` (comma separated for several). The browser and system come from the User-Agent: a hint, not a reliable device identity. IP addresses are personal data: tell your friend, keep `data/` on your computer (it is in `.gitignore`). Anyone you share the link with can use the platform's `/api` routes, including the read-only Moomoo prices and option chains from your OpenD.

## Gatekeeper (left menu → Strategies → Gatekeeper)
A GEX setup for SPY or QQQ. **Rule:** a strike with large positive gamma exposure (at least a quarter of the King's) that sits between the price and the **King** (the strike with the most gamma, the magnet; the price itself counts when it is at the strike). Price has to get through that strike to reach the King, so it is a gate: tagged **MEAN REVERT** while it holds, **BREAKOUT** after it flips. **States:** WATCH (price has not reached it), TESTING (at the node and closing beyond it), REJECT (candles close back on the approach side), BREAK (a candle closed through it), with "since 11:39 AM PT" for when the state began. **Counting tests:** today's 5-minute candles are walked against the node; a test starts when a candle comes within 0.12% of the strike and ends as a *hold* when a candle closes back more than twice that on the approach side, or a *break* when a candle closes beyond the strike by more than 0.12%. The card shows "Test #n today, held h, broke b" next to the rule of thumb quoted by GEX tools (~66% hold on the 1st test, ~66% on the 2nd, flips on the 3rd), which this app does not measure. The page also shows the gamma regime (positive: expect chop; negative: bigger swings), 0DTE GEX (next session's expiry when the market is closed), VEX (vanna exposure, all expiries and 0DTE), the King for all expiries and for 0DTE, call wall, put wall, zero gamma, a bar for where price sits between the walls, daily/weekly/monthly/annual 1-standard-deviation ranges from at-the-money IV, and a Trinity check (do SPX, SPY and QQQ share the same gamma regime). **Data:** option chains (open interest, IV) from Moomoo, or Yahoo when Moomoo-only is off, re-read every 5 minutes; candles and the price every 30 seconds, with everything recomputed on each pass or on ↻. Gamma and vanna are Black-Scholes estimates with dealers assumed long the calls and short the puts customers hold. SPX comes from Moomoo when OpenD serves the S&P 500 index and its options (the app tries the index codes `.SPX`, `.INX` and `SPX`); when it does not, SPX shows n/a and the Trinity compares the rest. `http://localhost:3000/api/moomoo-probe?symbol=SPX` shows what OpenD answers for each code. A rule-based reading rechecked on every refresh, not a forecast.
- **Gamma from Moomoo's own Greeks:** OpenD has no ready-made GEX figure (its API gives each option contract's open interest, implied volatility and Greeks), so GEX is built from those. Option chains from Moomoo now carry each contract's own delta, gamma and vega, and the gamma exposure per strike uses Moomoo's gamma when it agrees with the Black-Scholes figure near the money (otherwise, and with Yahoo, gamma is estimated from implied volatility). The zero-gamma price scan and vanna still use Black-Scholes. The Gatekeeper footer says which source was used.
- **Gatekeeper card:** the **📤 Card** button on the Gatekeeper page makes a shareable image (the same size and style as the P&L cards) for the ticker shown (SPY or QQQ): setup, state and "since" time, the rule, test count, the rule of thumb, regime, 0DTE GEX, VEX, King, walls, zero gamma and the wall bar. **Download**, **Share** (where the browser supports it) and **Copy image**, dark or light.
- **Gamma exposure chart (Gatekeeper page):** the same view as Moomoo's Options → Analysis → Gamma Exposure, built from OpenD's open interest and per-contract gamma: call bars up, put bars down, the aggregate GEX line (running total by strike), the call wall and put wall (the strikes with the biggest call and put gamma), the gamma flip (where the aggregate crosses zero, nearest the price), the last price and **max pain**; choose one expiration or the next four together and a strike range (±5% to ±40%). This is the strike-chart definition of the flip; the page's "Zero gamma" figure is where total gamma crosses zero if the price moved, so the two can differ.
- **Gatekeeper and the GEX levels use Moomoo only:** their option chains (open interest, IV and Moomoo's own Greeks), expirations and candles are requested with `source=moomoo`, which the server answers from OpenD or refuses (never Yahoo), whatever `MOOMOO_ONLY` says. Without Moomoo (the deployed site, or OpenD not running) they show the reason instead of Yahoo numbers. Moomoo's API has no GEX call of its own, so the exposure is computed here from Moomoo's per-contract open interest and gamma.
- **Options tab uses Moomoo only:** Best OTM (best call and put), 0DTE, By horizon and Full chain read their expirations and chains with `source=moomoo`: answered by OpenD or refused, never by Yahoo, whatever `MOOMOO_ONLY` says. Without Moomoo (OpenD not running, or the deployed site) the tab says why instead of showing Yahoo contracts. The live contract prices already came from Moomoo only.
- **Symbols that fail no longer show another symbol's chart:** when a symbol cannot be loaded the chart and price are cleared instead of leaving the previous symbol's candles under the new name (this is what made SPX look like SPY). Index codes can be typed the Moomoo way (`.SPX`, `.NDX`, `.DJI`, `.IXIC`, `.VIX`) as well as `SPX`. OpenD's limit of 60 market-snapshot requests per 30 seconds (option chains, scans, contract prices) is now respected: requests wait their turn (at most 50 per 30 seconds) and a refusal is retried instead of showing "Disconnected".
- **OpenD request limits:** besides snapshots (60 per 30 s), OpenD allows only 10 option-chain requests and 10 option-expiration requests per 30 seconds, and 30 history requests; the server now waits for a free slot for each (it cannot fail with "high frequency") and the option calls allow up to a minute. A failed quote or option request now reports its own reason (for an index: which codes were tried), no longer an unrelated earlier error. Changing symbol gives the chart a fresh start: the old symbol's candles, indicators and price are never shown under the new name.
- **SPX / XSP / NDX from Moomoo:** the app now asks OpenD which US index codes it has (a read-only static-info request) and uses the one it lists for SPX, XSP, NDX, DJI, IXIC or VIX (with the market OpenD reports); if the live subscription for an index is refused it prices it from a snapshot instead. When OpenD still gives no price the message says what was tried and what OpenD answered. `http://localhost:3000/api/moomoo-probe?symbol=SPX` also lists the US indices OpenD knows.
- **SPX options work through `.SPX`** (OpenD lists 63 expirations for it). When OpenD gives no index price, the option chain centres its strikes on SPY x 10 and works out the index level from put-call parity (strike + call - put where they cost the same); the Gatekeeper uses that level for SPX in the Trinity. The probe (`/api/moomoo-probe?symbol=SPX`) now shows, per code, what the subscription, the basic quote, a snapshot and the static info each answer, with the exact error.
- **Gatekeeper for any ticker:** type any symbol with listed options into the Gatekeeper box (or use the chips: SPY, QQQ, SPX, the symbol on your chart, and the last one you used, which is remembered). The setup, regime, GEX levels, expected moves, gamma chart and the 📤 Card work for it. The Trinity (SPX, SPY, QQQ) only appears for those three. Stocks without same-day expiries show "GEX, nearest expiry" in place of 0DTE.
- **SPX price:** your OpenD answers `.SPX: US stock indices are not supported` for the index price and candles (it does serve SPX and XSP options, with their expirations and chains). So the SPX level in the header comes from the nearest expiry's put-call parity (strike + call - put where they cost the same), cached for 20 seconds, and the header says "Live · Moomoo, implied from options". It is an options-implied level, not an index quote, and there are no SPX candles from Moomoo (the chart says so). The Gatekeeper uses the same level for SPX.
- **Schwab for indices (optional, read-only):** the **Schwab** button in the top bar opens a setup screen. (1) Type your app key, secret and callback URL from developer.schwab.com (stored only in `data/schwab.json` on this computer, git-ignored, never sent back to the browser). (2) Click **Log in with Schwab**: Schwab's login opens in a new tab, you log in and accept the terms, and the app finishes the connection by itself (it listens on `https://127.0.0.1:8182/callback`, this computer only, with a self-signed certificate: the first time, choose Advanced, Proceed in the browser warning). Set exactly that callback URL in your Schwab app. If your Schwab app has a different callback, paste the address the browser ends on into the screen instead. While connected, SPX, NDX, DJI, Nasdaq Composite, Russell 2000, VIX and XSP get real quotes and candles (1m to monthly; 2m, 1h and 4h are built from Schwab's 1/30-minute candles; seconds timeframes still come from the live price) and the header says "Schwab". Index option chains still come from Moomoo first, Schwab only if Moomoo cannot. Everything else stays on Moomoo. Schwab's login lapses after about 7 days and cannot be extended: the button shows the days left (orange under 2, "reconnect" once lapsed) and step 2 takes about a minute. The setup endpoints refuse requests that come through a tunnel or from another computer. Not tested against Schwab's live servers here (no account): if Schwab answers differently the screen shows its error text.
- **Gatekeeper plain-English reading:** under the headline box, a LEAN CALLS / LEAN PUTS / WAIT block says what the gamma levels imply right now: the target (next wall or the King), what would make the idea wrong (a candle closing back through the node), reward next to risk, and whether a 0DTE or a longer expiry fits the target distance (from the expected move). Rules: node rejecting from below the King leans puts, from above leans calls; a close through the node leans toward the King; testing or not yet reached says WAIT; the 3rd test of a node says stand aside; no node falls back to the put/call walls in positive gamma only (weak) and otherwise WAIT. "More / fewer conditions line up" counts regime, node size, test number, SPX/SPY/QQQ agreement and reward/risk: it is not a probability. It describes the gamma map, which rests on an assumption about dealer positioning; the hold rates are unmeasured rules of thumb.
- **Gatekeeper full screen:** the **⤢ Full screen** button in the Gatekeeper header opens it over the whole window (like the Air Gap dashboard): the headline card and the LEAN CALLS / PUTS / WAIT block on the left, the levels and wall bar in the middle, the large strike chart on the right, then expected moves and Trinity underneath. Same live data and ticker chips; **✕ Close** or Esc returns to the side panel. Below 1100 px wide it stacks in one column.
- **Overnight overlay for indices (Schwab):** a cash index like SPX has no values before 9:30 or after 16:00 ET, so the chart used to stop at the close. With **After Hours** ticked, SPX, NDX, DJI and RUT now continue with the matching futures (ES, NQ, YM, RTY) from Schwab for the pre-market, after-hours and overnight candles. The futures trade at a premium to the index, so those candles are shifted by the gap between the two at the nearest candle both have (the line carries on from the index close instead of jumping); the shift is a constant, not a forecast. The header price outside regular hours is the futures level on the same basis and says "Schwab + ES futures overnight"; the chart badge says "Schwab + futures overnight". Between about 16:00 and the next open the index itself is unchanged, so the move you see is the futures' move. Not checked against Schwab's live futures data here: if its `/ES` history or quote answers differently, the overlay is skipped and the chart shows the index only (a warning is printed in the terminal).
- **Ticker logos and full names:** the chart header shows the company logo and full name next to the symbol (AAPL, Apple Inc.), the watchlist has a logo on every row, and positions show a small logo. Names come from the quote feed (Moomoo, Schwab or Yahoo) and fixed names for indices and futures (SPX: S&P 500 Index). Logos are loaded by your browser from free image services (financialmodelingprep.com first, then parqet.com; they see the ticker you are looking at and nothing else) and are skipped for indices, futures and options, which show their initials on a coloured disc, as does any ticker without a logo. While Schwab is connected, stock names are looked up there once per symbol (`/api/name`, kept on this computer) so they read "Apple Inc." instead of the shorter "Apple" that Moomoo sends; without Schwab the quote feed's name is shown.
- **Choose the data API (top bar > Data):** tick **Moomoo API**, **Schwab API** or both, and the app uses what is ticked (the page reloads to restart prices and the live stream). **Both:** Moomoo for stocks and options, Schwab for indices, overnight index futures and company names. **Moomoo only:** as before (SPX is implied from options). **Schwab only:** quotes, candles, option chains and the watchlist for every symbol come from Schwab (stocks, ETFs, indices, futures candles); scans, Moomoo lists, politician trades and the live push stream need Moomoo, so they say so instead of falling back to Yahoo. A source that is not set up (no OpenD, or not logged in to Schwab) is greyed and cannot be ticked, at least one must stay ticked, and the choice is kept in `data/sources.json`. The menu also holds the Schwab login and keys screen and shows the days left on the login. Schwab-only stock quotes and extended-hours fields follow Schwab's documented response and have not been tried against the live service here.
- **Index option chains read a narrower band:** an index chain is thousands of contracts, which was enough to hit OpenD's request limits and make the SPX price time out. Pricing an index from its options now reads only the strikes within 2% of the price (one snapshot request), index chains in the Options and Gatekeeper tabs within 15%, concurrent requests share one computation, and the price request may take up to 30 seconds the first time.
