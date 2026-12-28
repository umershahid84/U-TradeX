import React from 'react';
import { Icon } from './Icon';
import { DrawingTool } from '../utils/drawings';
import './DrawingTools.css';

interface DrawingToolsProps {
  onToolSelect: (tool: DrawingTool) => void;
  selectedTool: DrawingTool;
  magnet: boolean;
  onMagnet: () => void;
  onUndo: () => void;
  onClearAll: () => void;
  /** The tools are buttons of the side menu instead */
  hidden?: boolean;
}

export const DRAWING_TOOLS: { id: DrawingTool; label: string; hint: string }[] = [
  { id: 'none', label: 'Cursor', hint: 'click a drawing to select it' },
  { id: 'trendline', label: 'Trend line', hint: 'click two points, or press and drag (Shift keeps it level)' },
  { id: 'horizontal', label: 'Horizontal line', hint: 'click a price' },
  { id: 'vertical', label: 'Vertical line', hint: 'click a time' },
  { id: 'rectangle', label: 'Rectangle', hint: 'click two corners, or press and drag' },
  { id: 'fibonacci', label: 'Fib retracement', hint: 'click the start and end of the move, or press and drag' },
  { id: 'measure', label: 'Measure', hint: 'price, percent, bars and time between two points; the next click clears it' },
];
/** The icon of a tool ('none' is the cursor) */
export const toolIcon = (id: DrawingTool) => (id === 'none' ? 'cursor' : id);
export const MAGNET_HINT = 'Magnet: snap drawings to the open, high, low or close of a candle (hold Ctrl to switch it for one point)';

/** Slim tool rail along the edge of the chart */
export const DrawingTools: React.FC<DrawingToolsProps> = ({ onToolSelect, selectedTool, magnet, onMagnet, onUndo, onClearAll, hidden }) =>
  hidden ? null : (
  <div className="drawing-rail" role="toolbar" aria-label="Drawing tools">
    {DRAWING_TOOLS.map((tool) => (
      <button key={tool.id} className={`rail-btn ${selectedTool === tool.id ? 'active' : ''}`} onClick={() => onToolSelect(tool.id)} title={`${tool.label}: ${tool.hint}`} aria-label={tool.label}>
        <Icon name={toolIcon(tool.id)} />
      </button>
    ))}
    <span className="rail-sep" />
    <button className={`rail-btn ${magnet ? 'active' : ''}`} onClick={onMagnet} title={MAGNET_HINT} aria-label="Magnet" aria-pressed={magnet}><Icon name="magnet" /></button>
    <button className="rail-btn" onClick={onUndo} title="Undo the last change" aria-label="Undo drawing"><Icon name="undo" /></button>
    <button className="rail-btn danger" onClick={onClearAll} title="Clear all drawings" aria-label="Clear all drawings"><Icon name="trash" /></button>
  </div>
);
