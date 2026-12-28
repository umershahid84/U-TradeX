# Putting U-TradeX online for several users

Each person signs in with an email and password and gets their own paper account, watchlist, indicators, layouts, settings and backtest
results. Prices never come from the site: each person runs a small program, the **data bridge**, on their own computer, which uses their own
Schwab developer app or their own Moomoo account.

| Where | What is kept there |
| --- | --- |
| Supabase (your free project) | Logins, paper accounts, settings, backtest results. No candles, no broker keys |
| Vercel | The web page itself and the Fear & Greed reading. Nothing personal |
| Each user's computer | Schwab key, secret and login (`.u-tradex` in the user folder). Never sent anywhere except to Schwab |

Without these settings nothing changes: `npm run dev` works as before, without accounts.

## Part 1: the owner, once

Menu names on Supabase and Vercel change now and then; look for the closest match.

1. **Supabase**: create a free project at supabase.com. Open **SQL Editor**, paste all of [`supabase/schema.sql`](../supabase/schema.sql) and press **Run**.
2. In the project's **API** settings copy the **Project URL** and the **publishable** (or **anon public**) key.
   These two are meant to be public. Never use the **secret** or **service_role** key here.
3. **Vercel**: import the GitHub repository (or open the project you already have) and add two environment variables:
   - `VITE_SUPABASE_URL` = the project URL
   - `VITE_SUPABASE_ANON_KEY` = the publishable / anon key

   Deploy again: they are read while the site is built.
   If people open the site at more than one address, also add `SITE_ORIGINS` with those addresses, separated by commas. The data bridge refuses any other.
   Vercel's own "system environment variables" must stay switched on (they are by default); that is how the bridge learns your address.
4. **Supabase > Authentication > URL configuration**: set **Site URL** to your site's address, and add the same address to **Redirect URLs**.
5. **Emails.** Supabase's built-in email is for trying things out: it sends very few and only to members of your own project. So either
   - add your own mail service under **Authentication > SMTP** (needed for "Forgot password?" and for confirming addresses), or
   - switch off **Confirm email** under the email sign-in settings. New users then get in at once, but "Forgot password?" will not reach them.
6. Anyone who finds the site can create an account. To keep it to people you know, switch off new sign-ups in the authentication settings after they have joined.

A free Supabase project is paused after a period without use; open its dashboard to start it again.

## Part 2: every user

1. Open the site in **Chrome, Edge or Firefox on a computer** and create an account.
2. Press **Connect data**, download the data bridge and start it. It needs Node.js 20 or newer (free, nodejs.org); on Windows the file opens that page if it is missing.
   Windows may warn that it does not know the file: **More info**, then **Run anyway**.
3. Type the pairing code from the bridge's window. If the browser asks whether the site may reach your computer or local network, choose **Allow**.
4. **Data > Schwab login & keys**: enter the key and secret of **your own** app from developer.schwab.com (its callback URL must be `https://127.0.0.1:8182/callback`)
   and log in. Schwab ends a login after about 7 days; the **Data** button counts down. Moomoo is found by itself while OpenD is running.
5. Keep the bridge window open while you use the site.
   On Windows there is also a version without a window (**No window: start it with Windows** in the same dialog). It starts when you sign in to Windows and
   puts **U-TradeX data bridge** in the Start menu: open that for a pairing code, to stop it, or to switch it off. After a new version, download the file again.

**Phones and Safari** cannot reach the bridge. Your account, settings and saved backtests open there, but without live prices.

## Good to know

- Take profits, stops, limit orders and the paper bot work only while the site is open in a browser with the bridge running.
- With the same account open on two devices, a trade on one shows on the other within about a minute. If both trade at the same moment, the first one saved counts
  and the other device says so.
- The bridge listens on `127.0.0.1` only, answers only your site's address and only browsers that were paired. It can read market data; it cannot place orders.
- Custom JavaScript indicators run as code in your browser, with access to your signed-in session. Only add scripts you trust.
- A new version of the bridge is offered under **Data > Data bridge** when there is one.
