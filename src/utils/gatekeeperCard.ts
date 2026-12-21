import type { GatekeeperData } from '../hooks/useGatekeeper';
import { CARD_H, CARD_W, drawLogo, roundRect } from './pnlCard';
import { fmtMoney, fmtPacific } from './gatekeeper';

const FONT = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
const COLORS = { REJECT: '#26a69a', TESTING: '#ffb74d', BREAK: '#ef5350', WATCH: '#5c6bc0', NONE: '#6e7391' } as const;
const money = (n: number) => `$${n.toFixed(2)}`;

/** A shareable image of the Gatekeeper setup for one ticker (same size and look as the P&L cards) */
export function renderGatekeeperCard(d: GatekeeperData, opts: { theme: 'dark' | 'light' }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d')!;
  const dark = opts.theme === 'dark';
  const node = d.node, tr = d.tracking, book = d.book;
  const state = node && tr ? tr.state : null;
  const accent = state ? COLORS[state] : COLORS.NONE;
  const text = dark ? '#f1f2fa' : '#161a33';
  const sub = dark ? '#8a8fb5' : '#5d6285';
  const chipBg = dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)';

  const bg = ctx.createLinearGradient(0, 0, CARD_W, CARD_H);
  bg.addColorStop(0, dark ? '#0a0e27' : '#ffffff');
  bg.addColorStop(1, dark ? '#101636' : '#eef0fb');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const glow = ctx.createRadialGradient(950, 220, 10, 950, 220, 420);
  glow.addColorStop(0, accent + '40');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 14, CARD_H);

  // brand and time
  drawLogo(ctx, 64, 40, 52);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = text;
  ctx.font = `700 28px ${FONT}`;
  ctx.fillText('U-Trade', 128, 66);
  const w1 = ctx.measureText('U-Trade').width;
  ctx.fillStyle = '#FFB300';
  ctx.fillText('X', 128 + w1, 66);
  ctx.fillStyle = sub;
  ctx.font = `500 20px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(`${new Date(d.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · ${fmtPacific(d.updatedAt)}`, CARD_W - 64, 66);
  ctx.textAlign = 'left';

  // title and chips
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = text;
  ctx.font = `800 64px ${FONT}`;
  ctx.fillText(`GATEKEEPER · ${d.symbol}`, 64, 170);
  let x = 64;
  const chip = (label: string, bg: string, fg: string) => {
    ctx.font = `700 22px ${FONT}`;
    const w = ctx.measureText(label).width + 32;
    ctx.fillStyle = bg;
    roundRect(ctx, x, 192, w, 40, 20);
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.fillText(label, x + 16, 220);
    x += w + 12;
  };
  if (node && tr) {
    chip(state === 'BREAK' ? 'BREAKOUT' : 'MEAN REVERT', chipBg, text);
    chip(tr.state, accent, '#ffffff');
    if (tr.since) {
      ctx.fillStyle = sub;
      ctx.font = `500 22px ${FONT}`;
      ctx.fillText(`since ${fmtPacific(tr.since)}`, x + 4, 220);
    }
  } else {
    chip('NO GATEKEEPER RIGHT NOW', chipBg, text);
  }

  // the rule
  if (node && tr) {
    ctx.fillStyle = '#26a69a';
    ctx.font = `800 70px ${FONT}`;
    ctx.fillText(`+GEX ${node.strike}`, 64, 322);
    const wGex = ctx.measureText(`+GEX ${node.strike}`).width;
    ctx.fillStyle = text;
    ctx.font = `700 44px ${FONT}`;
    ctx.fillText(fmtMoney(node.gex), 64 + wGex + 24, 322);
    ctx.fillStyle = sub;
    ctx.font = `500 26px ${FONT}`;
    const dist = ((d.spot - node.strike) / node.strike) * 100;
    const where = tr.position === 'at' ? 'price is at the node' : tr.position === 'through' ? 'price is through the node' : `price is ${Math.abs(dist).toFixed(2)}% ${dist >= 0 ? 'above' : 'below'} the node`;
    ctx.fillText(`between spot ${money(d.spot)} and the King ${node.king.strike}`, 64, 364);
    ctx.fillText(where, 64, 398);
    // tests and the rule of thumb
    ctx.fillStyle = text;
    ctx.font = `700 28px ${FONT}`;
    ctx.fillText(`Test #${tr.testNumber} today · held ${tr.held} · broke ${tr.broke}`, 64, 454);
    const odds: [string, string, boolean][] = [['1st test', '~66% hold', tr.testNumber === 1], ['2nd test', '~66% hold', tr.testNumber === 2], ['3rd test', 'flips', tr.testNumber >= 3]];
    odds.forEach(([a, b, on], i) => {
      const ox = 64 + i * 200;
      ctx.fillStyle = on ? accent + '33' : chipBg;
      roundRect(ctx, ox, 472, 186, 64, 12);
      ctx.fill();
      if (on) {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        roundRect(ctx, ox, 472, 186, 64, 12);
        ctx.stroke();
      }
      ctx.fillStyle = sub;
      ctx.font = `600 17px ${FONT}`;
      ctx.fillText(a.toUpperCase(), ox + 14, 497);
      ctx.fillStyle = text;
      ctx.font = `700 24px ${FONT}`;
      ctx.fillText(b, ox + 14, 524);
    });
  } else {
    ctx.fillStyle = sub;
    ctx.font = `500 30px ${FONT}`;
    ctx.fillText('No strike with large positive gamma sits between the price', 64, 320);
    ctx.fillText(`and the King${book?.king ? ` (${book.king.strike})` : ''}.`, 64, 362);
  }

  // right column: the picture around it
  const rows: [string, string][] = [
    ['Gamma regime', !book ? '—' : book.net >= 0 ? 'Positive · expect chop' : 'Negative · bigger swings'],
    [d.zeroIsToday ? '0DTE GEX' : 'Nearest-expiry GEX', d.zero ? fmtMoney(d.zero.net) : '—'],
    ['VEX', book ? fmtMoney(book.vex) : '—'],
    ['King', book?.king ? `${book.king.strike} (${fmtMoney(book.king.net)})` : '—'],
    ['Call wall', book?.callWall != null ? money(book.callWall) : '—'],
    ['Put wall', book?.putWall != null ? money(book.putWall) : '—'],
    ['Zero gamma', book?.zeroGamma != null ? money(book.zeroGamma) : '—'],
  ];
  const colX = 690;
  rows.forEach(([a, b], i) => {
    const y = 296 + i * 40;
    ctx.fillStyle = sub;
    ctx.font = `600 18px ${FONT}`;
    ctx.fillText(a.toUpperCase(), colX, y);
    ctx.fillStyle = text;
    ctx.font = `700 26px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(b, CARD_W - 64, y);
    ctx.textAlign = 'left';
  });

  // where price sits between the walls
  const pw = book?.putWall ?? null, cw = book?.callWall ?? null;
  if (pw !== null && cw !== null && cw > pw) {
    const pos = Math.max(0, Math.min(1, (d.spot - pw) / (cw - pw)));
    const bx = 64, bw = CARD_W - 128, by = 580;
    const g = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    g.addColorStop(0, '#ef5350');
    g.addColorStop(0.5, '#ffca28');
    g.addColorStop(1, '#26a69a');
    ctx.fillStyle = g;
    roundRect(ctx, bx, by, bw, 12, 6);
    ctx.fill();
    ctx.fillStyle = text;
    roundRect(ctx, bx + pos * bw - 3, by - 6, 6, 24, 3);
    ctx.fill();
    ctx.font = `600 18px ${FONT}`;
    ctx.fillStyle = '#ef5350';
    ctx.fillText(`Put wall ${money(pw)}`, bx, by + 40);
    ctx.fillStyle = sub;
    ctx.textAlign = 'center';
    ctx.fillText(`${money(d.spot)} · ${Math.round(pos * 100)}%`, bx + bw / 2, by + 40);
    ctx.fillStyle = '#26a69a';
    ctx.textAlign = 'right';
    ctx.fillText(`Call wall ${money(cw)}`, bx + bw, by + 40);
    ctx.textAlign = 'left';
  }

  // the honest footer
  ctx.fillStyle = sub;
  ctx.font = `500 16px ${FONT}`;
  ctx.fillText('Estimated from open interest, dealers assumed long calls / short puts. A rule of thumb rechecked on every refresh, not a forecast.', 64, CARD_H - 22);
  return canvas;
}
