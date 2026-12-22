/**
 * Unified layout engine entry point for Kite Inline Interactive Surfaces.
 * Re-exports Sugiyama layered graph layout (`layoutDiagram`, `layoutState`)
 * and structured canvas layouts (`layoutErd`, `layoutSequence`, `layoutTimeline`).
 */

export {
  buildRoundedOrthoPath,
  DIAGRAM_SIZING,
  EDGE_CORNER_RADIUS,
  layoutDiagram,
  layoutState,
  STATE_SIZING,
  type EdgeRoute,
  type GraphLayout,
  type LayoutSizing,
  type Point,
  type Rect,
} from './layoutDiagram';

export {
  formatUtcDay,
  layoutErd,
  layoutSequence,
  layoutTimeline,
  parseUtcDay,
  type ErdColumnAnchor,
  type ErdLayout,
  type ErdRelationRoute,
  type SequenceActivationLayout,
  type SequenceFragmentLayout,
  type SequenceLayout,
  type SequenceLifelineLayout,
  type SequenceMessageLayout,
  type TimelineLayout,
  type TimelineTaskLayout,
} from './layoutStructured';
