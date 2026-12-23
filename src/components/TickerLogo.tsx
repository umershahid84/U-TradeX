import React, { useState } from 'react';
import { hasLogo, logoUrls } from '../utils/symbolInfo';
import './TickerLogo.css';

const COLORS = ['#2962ff', '#26a69a', '#ab47bc', '#ef6c00', '#00838f', '#c2185b', '#5c6bc0', '#7cb342'];
const colorOf = (s: string) => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
// symbols whose logo could not be loaded: not asked again this session
const failed = new Set<string>();

/** Company logo for a ticker; indices, futures and unknown logos show the initials on a coloured disc */
export const TickerLogo: React.FC<{ symbol: string; size?: number }> = ({ symbol, size = 22 }) => {
  const [step, setStep] = useState(0);
  const urls = logoUrls(symbol);
  const initials = symbol.replace(/^\^/, '').replace(/=F$/, '').slice(0, symbol.replace(/^\^/, '').length > 3 ? 2 : 3).toUpperCase();
  const style = { width: size, height: size, fontSize: Math.max(8, size * 0.38) };
  if (!hasLogo(symbol) || failed.has(symbol) || step >= urls.length) {
    return <span className="tl tl-fallback" style={{ ...style, background: colorOf(symbol) }} aria-hidden>{initials}</span>;
  }
  return (
    <img
      key={`${symbol}-${step}`}
      className="tl"
      style={style}
      src={urls[step]}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onLoad={(e) => { if ((e.currentTarget as HTMLImageElement).naturalWidth < 8) setStep((v) => v + 1); }}
      onError={() => { if (step + 1 >= urls.length) failed.add(symbol); setStep((v) => v + 1); }}
    />
  );
};
