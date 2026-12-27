import React from 'react';
import { Icon } from './Icon';
import './DrawingTools.css';

export type DrawingTool =
  | 'none'
  | 'trendline'
  | 'horizontal'
  | 'rectangle'
  | 'fibonacci';

interface DrawingToolsProps {
  onToolSelect: (tool: DrawingTool) => void;
  selectedTool: DrawingTool;
  onClearAll: () => void;
  /** The tools are buttons of the side menu instead */
  hidden?: boolean;
}

export const DRAWING_TOOLS: { id: DrawingTool; label: string; icon: string }[] = [
  { id: 'none', label: 'Cursor', icon: 'cursor' },
  { id: 'trendline', label: 'Trend Line', icon: 'trendline' },
  { id: 'horizontal', label: 'Horizontal Line', icon: 'horizontal' },
  { id: 'rectangle', label: 'Rectangle', icon: 'rectangle' },
  { id: 'fibonacci', label: 'Fibonacci', icon: 'fibonacci' },
];

/** Slim vertical tool rail along the left edge of the chart */
export const DrawingTools: React.FC<DrawingToolsProps> = ({ onToolSelect, selectedTool, onClearAll, hidden }) =>
  hidden ? null : (
  <div className="drawing-rail" role="toolbar" aria-label="Drawing tools">
    {DRAWING_TOOLS.map((tool) => (
      <button
        key={tool.id}
        className={`rail-btn ${selectedTool === tool.id ? 'active' : ''}`}
        onClick={() => onToolSelect(tool.id)}
        title={tool.label}
        aria-label={tool.label}
      >
        <Icon name={tool.icon} />
      </button>
    ))}
    <span className="rail-sep" />
    <button className="rail-btn danger" onClick={onClearAll} title="Clear all drawings" aria-label="Clear all drawings">
      <Icon name="trash" />
    </button>
  </div>
);
