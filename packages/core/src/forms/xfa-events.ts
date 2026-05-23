/**
 * XFA Event Model per §10 and §11.
 *
 * Event types:
 *   initialize, ready, docReady, indexChange,
 *   calculate, validate, format,
 *   mouseEnter, mouseLeave, mouseDown, mouseUp,
 *   click, enter, exit, change, focus, blur
 *
 * Events bubble from the target node up through its ancestors.
 * Handlers can cancel events to prevent further processing.
 */

import type { XfaTemplateNode, XfaEventType, XfaScriptLanguage, XfaTemplateDom } from './xfa-types';
import { resolveSom } from './xfa-som';

// ---------------------------------------------------------------------------
// Event types
// ---------------------------------------------------------------------------

export interface XfaEvent {
  /** Event type (e.g. 'click', 'calculate', 'validate'). */
  type: XfaEventType;
  /** Target template node. */
  target: XfaTemplateNode;
  /** Name attribute from the <event> element. */
  name: string;
  /** Whether the event has been cancelled. */
  cancelled: boolean;
  /** Event-specific data. */
  data: Record<string, any>;
  /** Result of the event handler (for calculate/validate). */
  result?: any;
  /** Error message if handler failed. */
  error?: string;
  /** New text value after a change event. */
  newText?: string;
  /** Previous text value before a change event. */
  prevText?: string;
  /** Key character from a keystroke event. */
  key?: string;
  /** Change delta from a change event. */
  change?: string;
  /** Selection start index. */
  selStart?: number;
  /** Selection end index. */
  selEnd?: number;
  /** Allow arbitrary additional properties. */
  [key: string]: any;
}

// ---------------------------------------------------------------------------
// Event handler
// ---------------------------------------------------------------------------

export interface XfaEventHandler {
  /** Event activity type. */
  activity: XfaEventType;
  /** Event name (for named events). */
  name: string;
  /** Script content. */
  script: string;
  /** Script language. */
  language: XfaScriptLanguage;
  /** Run-at: client, server, both. */
  runAt?: string;
}

// ---------------------------------------------------------------------------
// Event collection
// ---------------------------------------------------------------------------

/**
 * Collect all event handlers for a given event type from a template node.
 * Walks the node's children looking for <event activity="…"> elements
 * and extracts the <script> content from each.
 */
export function collectEventHandlers(
  node: XfaTemplateNode,
  eventType: XfaEventType,
): XfaEventHandler[] {
  const handlers: XfaEventHandler[] = [];

  for (const child of node.children) {
    if (child.domType === 'event') {
      const activity = child.attributes['activity'] as XfaEventType;
      if (activity !== eventType) continue;

      const name = child.attributes['name'] ?? '';
      const scriptChild = child.children.find(c => c.domType === 'script');
      const scriptBody = scriptChild?.attributes['_body'] ?? '';
      const contentType = scriptChild?.attributes['contentType'] ?? '';
      const language = contentType === 'application/x-formcalc' ? 'formcalc' : 'javascript';
      const runAt = child.attributes['runAt'] ?? 'client';

      handlers.push({
        activity: eventType,
        name,
        script: scriptBody,
        language,
        runAt,
      });
    }
  }

  return handlers;
}

/**
 * Collect event handlers by walking up the ancestor chain.
 * Implements the bubbling phase of XFA events.
 */
export function collectBubblingHandlers(
  node: XfaTemplateNode,
  eventType: XfaEventType,
): XfaEventHandler[] {
  const allHandlers: XfaEventHandler[] = [];
  let current: XfaTemplateNode | null = node;

  while (current) {
    const handlers = collectEventHandlers(current, eventType);
    allHandlers.push(...handlers);
    current = current.parent;
  }

  return allHandlers;
}

/**
 * Collect event handlers by walking from root DOWN to the target node.
 * Implements the capture phase of XFA events.
 */
export function collectCaptureHandlers(
  templateDom: XfaTemplateDom,
  targetPath: string,
  activity: XfaEventType,
): XfaEventHandler[] {
  const result: XfaEventHandler[] = [];
  const segments = targetPath.split('.');
  for (let i = 0; i < segments.length; i++) {
    const ancestorPath = segments.slice(0, i + 1).join('.');
    const ancestor = resolveSom(templateDom, ancestorPath);
    if (ancestor && !Array.isArray(ancestor) && 'domType' in ancestor && typeof ancestor.domType === 'string') {
      const handlers = collectEventHandlers(ancestor as XfaTemplateNode, activity);
      result.push(...handlers);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Event dispatch
// ---------------------------------------------------------------------------

export interface EventDispatchResult {
  /** Whether the event was cancelled by a handler. */
  cancelled: boolean;
  /** The result value from the last handler (for calculate/validate). */
  result?: any;
  /** Error messages from failed handlers. */
  errors: string[];
}

/**
 * Dispatch an event to a node. Handlers are invoked in order (node-first,
 * then bubbling ancestors). If any handler cancels the event, subsequent
 * handlers are skipped.
 */
export function dispatchEvent(
  node: XfaTemplateNode,
  eventType: XfaEventType,
  data: Record<string, any> = {},
  handlerFn?: (handler: XfaEventHandler, event: XfaEvent) => void,
): EventDispatchResult {
  const handlers = collectBubblingHandlers(node, eventType);
  const event: XfaEvent = {
    type: eventType,
    target: node,
    name: '',
    cancelled: false,
    data,
  };

  // Populate xfa.event properties for change events
  if (eventType === 'change') {
    if (data.newText !== undefined) event.newText = String(data.newText);
    if (data.prevText !== undefined) event.prevText = String(data.prevText);
    if (data.change !== undefined) event.change = String(data.change);
  }
  // Copy through any kebab-case data keys as camelCase for compat
  if (data.selStart !== undefined) event.selStart = Number(data.selStart);
  if (data.selEnd !== undefined) event.selEnd = Number(data.selEnd);
  if (data.key !== undefined) event.key = String(data.key);

  const errors: string[] = [];

  for (const handler of handlers) {
    if (event.cancelled) break;

    try {
      if (handlerFn) {
        handlerFn(handler, event);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    cancelled: event.cancelled,
    result: event.result,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Event phase constants
// ---------------------------------------------------------------------------

/** Events that fire on the document (no target node). */
export const DOCUMENT_EVENTS: XfaEventType[] = [
  'initialize', 'ready', 'docReady',
];

/** Events that fire on fields during user interaction. */
export const FIELD_EVENTS: XfaEventType[] = [
  'mouseEnter', 'mouseLeave', 'mouseDown', 'mouseUp',
  'click', 'enter', 'exit', 'change', 'focus', 'blur',
];

/** Events that fire during form processing. */
export const PROCESSING_EVENTS: XfaEventType[] = [
  'calculate', 'validate', 'format', 'indexChange',
];

/**
 * Determine the event phase order for a given event type.
 * Some events (initialize, calculate, validate, format) fire
 * top-down (from root to leaves), while interaction events
 * bubble bottom-up.
 */
export function getEventPropagationOrder(eventType: XfaEventType): 'top-down' | 'bottom-up' {
  switch (eventType) {
    case 'initialize':
    case 'ready':
    case 'docReady':
    case 'calculate':
    case 'validate':
    case 'format':
      return 'top-down';
    default:
      return 'bottom-up';
  }
}
