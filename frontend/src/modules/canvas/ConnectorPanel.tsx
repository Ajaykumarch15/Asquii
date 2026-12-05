/**
 * Contextual properties panel for a selected line / connector node.
 *
 * Every control funnels through `onChange`, which the canvas coalesces into a
 * single history entry per interaction (drag or click), so a slider sweep is
 * one undo step rather than dozens.
 */
import {
  Circle as CircleIcon,
  CornerDownRight,
  Link2,
  Minus,
  PenLine,
  Spline,
  X,
} from "lucide-react";
import {
  STROKE_COLORS,
  type ConnectorData,
  type Routing,
} from "./connectors";
import type { ArrowKind, LineCap, LineType } from "./geometry";

type Props = {
  data: ConnectorData;
  onChange: (edit: (data: ConnectorData) => ConnectorData) => void;
  onClose: () => void;
};

const ROUTINGS: { routing: Routing; label: string; icon: React.ReactNode }[] = [
  { routing: "straight", label: "Straight", icon: <Minus size={14} /> },
  { routing: "curved", label: "Curved (Bezier)", icon: <Spline size={14} /> },
  { routing: "elbow", label: "Elbow (90°)", icon: <CornerDownRight size={14} /> },
  { routing: "freeform", label: "Freeform", icon: <PenLine size={14} /> },
];

const LINE_TYPES: { value: LineType; label: string; preview: React.CSSProperties }[] = [
  { value: "solid", label: "Solid", preview: { borderTop: "2px solid currentColor" } },
  { value: "dashed", label: "Dashed", preview: { borderTop: "2px dashed currentColor" } },
  { value: "dotted", label: "Dotted", preview: { borderTop: "2px dotted currentColor" } },
  { value: "dash-dot", label: "Dash-dot", preview: { borderTop: "2px dashed currentColor", opacity: 0.6 } },
  { value: "custom", label: "Custom", preview: { borderTop: "3px double currentColor" } },
];

const ARROW_KINDS: ArrowKind[] = ["none", "triangle", "open", "filled", "circle", "diamond"];
const LINE_CAPS: LineCap[] = ["butt", "round", "square"];

/** Switching routing keeps the point chain but drops stale curve controls. */
function withRouting(data: ConnectorData, routing: Routing): ConnectorData {
  if (routing === data.routing) return data;
  const next: ConnectorData = { ...data, routing };
  if (routing !== "curved") delete next.controls;
  if (routing === "elbow" && data.points.length === 0) next.elbowDirection = data.elbowDirection ?? "h";
  return next;
}

export function ConnectorPanel({ data, onChange, onClose }: Props) {
  const style = data.style;
  const arrows = data.arrows;

  const section = (title: string, children: React.ReactNode) => (
    <section className="canvas-panel-section" aria-label={title}>
      <h4 className="canvas-panel-title">{title}</h4>
      {children}
    </section>
  );

  return (
    <aside className="canvas-panel" aria-label="Line and connector properties">
      <header className="canvas-panel-header">
        <Link2 size={15} aria-hidden="true" />
        <span>Connector</span>
        <button
          type="button"
          className="canvas-panel-close"
          onClick={onClose}
          title="Close panel (Esc)"
          aria-label="Close properties panel"
        >
          <X size={14} />
        </button>
      </header>

      {section(
        "Routing",
        <div className="canvas-panel-row" role="group" aria-label="Routing">
          {ROUTINGS.map(item => (
            <button
              key={item.routing}
              type="button"
              className={`canvas-panel-chip ${data.routing === item.routing ? "canvas-panel-chip-active" : ""}`}
              onClick={() => onChange(d => withRouting(d, item.routing))}
              title={item.label}
              aria-pressed={data.routing === item.routing}
            >
              {item.icon}
            </button>
          ))}
        </div>,
      )}

      {data.routing === "elbow" &&
        section(
          "Elbow direction",
          <div className="canvas-panel-row" role="group" aria-label="Elbow direction">
            {(["h", "v"] as const).map(dir => (
              <button
                key={dir}
                type="button"
                className={`canvas-panel-chip ${(data.elbowDirection ?? "h") === dir ? "canvas-panel-chip-active" : ""}`}
                onClick={() => onChange(d => ({ ...d, elbowDirection: dir }))}
                title={dir === "h" ? "Horizontal first" : "Vertical first"}
                aria-pressed={(data.elbowDirection ?? "h") === dir}
              >
                {dir === "h" ? "→ then ↓" : "↓ then →"}
              </button>
            ))}
          </div>,
        )}

      {data.routing === "freeform" &&
        section(
          "Segments",
          <label className="canvas-panel-inline">
            <input
              type="checkbox"
              checked={data.smooth === true}
              onChange={e => onChange(d => ({ ...d, smooth: e.target.checked }))}
            />
            <span>Smooth segments</span>
          </label>,
        )}

      {section(
        "Stroke",
        <>
          <div className="canvas-panel-swatches" role="group" aria-label="Stroke colour">
            {STROKE_COLORS.map(color => (
              <button
                key={color}
                type="button"
                className={`canvas-panel-swatch ${style.stroke === color ? "canvas-panel-swatch-active" : ""}`}
                style={{ background: color }}
                onClick={() => onChange(d => ({ ...d, style: { ...d.style, stroke: color } }))}
                title={`Stroke ${color}`}
                aria-label={`Stroke colour ${color}`}
              />
            ))}
            <input
              type="color"
              className="canvas-panel-color"
              value={style.stroke}
              onChange={e => onChange(d => ({ ...d, style: { ...d.style, stroke: e.target.value } }))}
              title="Custom stroke colour"
              aria-label="Custom stroke colour"
            />
          </div>

          <label className="canvas-panel-field">
            <span>Width</span>
            <input
              type="range"
              min={0.5}
              max={12}
              step={0.5}
              value={style.strokeWidth}
              onChange={e =>
                onChange(d => ({ ...d, style: { ...d.style, strokeWidth: Number(e.target.value) } }))
              }
              aria-label="Stroke width"
            />
            <output>{style.strokeWidth}px</output>
          </label>

          <label className="canvas-panel-field">
            <span>Opacity</span>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={style.opacity}
              onChange={e =>
                onChange(d => ({ ...d, style: { ...d.style, opacity: Number(e.target.value) } }))
              }
              aria-label="Stroke opacity"
            />
            <output>{Math.round(style.opacity * 100)}%</output>
          </label>
        </>,
      )}

      {section(
        "Line pattern",
        <>
          <div className="canvas-panel-row" role="group" aria-label="Line pattern">
            {LINE_TYPES.map(item => (
              <button
                key={item.value}
                type="button"
                className={`canvas-panel-chip ${style.lineType === item.value ? "canvas-panel-chip-active" : ""}`}
                onClick={() => onChange(d => ({ ...d, style: { ...d.style, lineType: item.value } }))}
                title={item.label}
                aria-pressed={style.lineType === item.value}
              >
                <span className="canvas-panel-preview" style={item.preview} />
              </button>
            ))}
          </div>
          {style.lineType === "custom" && (
            <label className="canvas-panel-field">
              <span>Dash pattern</span>
              <input
                type="text"
                className="canvas-panel-input"
                value={(style.dashPattern ?? []).join(", ")}
                placeholder="8, 6, 2, 6"
                onChange={e => {
                  const values = e.target.value
                    .split(/[\s,]+/)
                    .map(v => Number(v))
                    .filter(v => Number.isFinite(v) && v >= 0);
                  onChange(d => ({
                    ...d,
                    style: { ...d.style, dashPattern: values.length >= 2 ? values : undefined },
                  }));
                }}
                aria-label="Custom dash pattern"
              />
            </label>
          )}
          <label className="canvas-panel-field">
            <span>Line cap</span>
            <select
              value={style.lineCap}
              onChange={e =>
                onChange(d => ({ ...d, style: { ...d.style, lineCap: e.target.value as LineCap } }))
              }
              aria-label="Line cap"
            >
              {LINE_CAPS.map(cap => (
                <option key={cap} value={cap}>
                  {cap}
                </option>
              ))}
            </select>
          </label>
        </>,
      )}

      {section(
        "Arrowheads",
        <>
          <label className="canvas-panel-field">
            <span>Start</span>
            <select
              value={arrows.start}
              onChange={e => onChange(d => ({ ...d, arrows: { ...d.arrows, start: e.target.value as ArrowKind } }))}
              aria-label="Start arrowhead"
            >
              {ARROW_KINDS.map(kind => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </select>
          </label>
          <label className="canvas-panel-field">
            <span>End</span>
            <select
              value={arrows.end}
              onChange={e => onChange(d => ({ ...d, arrows: { ...d.arrows, end: e.target.value as ArrowKind } }))}
              aria-label="End arrowhead"
            >
              {ARROW_KINDS.map(kind => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </select>
          </label>
          <label className="canvas-panel-field">
            <span>Size</span>
            <input
              type="range"
              min={4}
              max={30}
              step={1}
              value={arrows.size}
              onChange={e => onChange(d => ({ ...d, arrows: { ...d.arrows, size: Number(e.target.value) } }))}
              aria-label="Arrowhead size"
            />
            <output>{arrows.size}px</output>
          </label>
          <div className="canvas-panel-row">
            <button
              type="button"
              className="canvas-panel-chip"
              onClick={() => onChange(d => ({ ...d, arrows: { ...d.arrows, start: "none", end: "triangle" } }))}
              title="Arrow pointing to the end"
            >
              <CircleIcon size={12} /> →
            </button>
            <button
              type="button"
              className="canvas-panel-chip"
              onClick={() =>
                onChange(d => ({ ...d, arrows: { ...d.arrows, start: "triangle", end: "triangle" } }))
              }
              title="Double-headed arrow"
            >
              ↔
            </button>
            <button
              type="button"
              className="canvas-panel-chip"
              onClick={() => onChange(d => ({ ...d, arrows: { start: "none", end: "none", size: d.arrows.size } }))}
              title="Plain line (no arrowheads)"
            >
              —
            </button>
          </div>
        </>,
      )}

      {section(
        "Label",
        data.label ? (
          <div className="canvas-panel-row">
            <span className="canvas-panel-hint">Double-click the label on the canvas to edit it.</span>
            <button
              type="button"
              className="canvas-panel-chip"
              onClick={() => onChange(d => ({ ...d, label: undefined }))}
              title="Remove the label"
            >
              Remove
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="canvas-panel-chip"
            onClick={() =>
              onChange(d => ({
                ...d,
                label: { text: "Label", position: 0.5, offsetX: 0, offsetY: 0 },
              }))
            }
            title="Add a label at the connector midpoint"
          >
            Add label
          </button>
        ),
      )}
    </aside>
  );
}
