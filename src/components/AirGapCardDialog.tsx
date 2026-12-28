import React, { useCallback } from 'react';
import { AirGapCardData, airGapCardFile, airGapCardTitle, renderAirGapCard } from '../utils/airGapCard';
import { CardDialog, CardTheme } from './CardDialog';

/** An air gap idea or list as an image to download, share or copy */
export const AirGapCardDialog: React.FC<{ data: AirGapCardData; onClose: () => void }> = ({ data, onClose }) => {
  const render = useCallback((theme: CardTheme) => renderAirGapCard(data, { theme }), [data]);
  return <CardDialog title={airGapCardTitle(data)} fileName={airGapCardFile(data)} render={render} onClose={onClose} />;
};
