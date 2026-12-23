import React, { useEffect, useReducer } from 'react';
import { fullNameOf, nameOf, onFullNames, requestFullName } from '../utils/symbolInfo';

/** The company's full name: Schwab's ("Apple Inc.") when it has been looked up, else the quote feed's name */
export const FullName: React.FC<{ symbol: string; fallback?: string; className?: string; empty?: string }> = ({ symbol, fallback, className, empty }) => {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onFullNames(bump), []);
  useEffect(() => requestFullName(symbol), [symbol]);
  const text = fullNameOf(symbol) || fallback || nameOf(symbol) || empty || '';
  return text ? <span className={className} title={text}>{text}</span> : null;
};
