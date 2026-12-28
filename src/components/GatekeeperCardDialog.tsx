import React, { useCallback } from 'react';
import type { GatekeeperData } from '../hooks/useGatekeeper';
import { renderGatekeeperCard } from '../utils/gatekeeperCard';
import { CardDialog, CardTheme } from './CardDialog';

/** Preview of the Gatekeeper card with download, share and copy, like the P&L cards */
export const GatekeeperCardDialog: React.FC<{ data: GatekeeperData; onClose: () => void }> = ({ data, onClose }) => {
  const render = useCallback((theme: CardTheme) => renderGatekeeperCard(data, { theme }), [data]);
  return <CardDialog title={`Gatekeeper card · ${data.symbol}`} fileName={`gatekeeper-${data.symbol}`} render={render} onClose={onClose} />;
};
