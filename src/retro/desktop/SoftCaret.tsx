import { useEffect, useRef, type RefObject } from "react";

/*
 * A drawn text caret for the 3D desktop.
 *
 * Why: in 3D, drei's <Html transform> shrinks the desktop by ~625x inside a CSS matrix3d and the
 * camera's perspective blows it back up. Chromium sizes the native caret at the shrunken scale, so a
 * 1px caret comes out as a black bar hundreds of px wide (or not at all, depending on the GPU path).
 * retro.css makes the native caret transparent in 3D, and this draws a normal one instead.
 *
 * How: everything is measured in desktop layout px (offsetLeft/offsetTop), which CSS transforms
 * don't touch, so the 3D projection never matters. The caret's spot inside the field comes from an
 * off-screen "mirror" div that copies the field's text styles. A rAF loop runs only while a text
 * field in the desktop has focus, and writes styles directly (no React state per frame).
 */

type TextField = HTMLInputElement | HTMLTextAreaElement;

const TEXT_INPUT_TYPES = new Set(["text", "email", "search", "url", "tel"]);

const COPIED_STYLES = [
  "font-family",
  "font-size",
  "font-style",
  "font-variant",
  "font-weight",
  "font-stretch",
  "letter-spacing",
  "word-spacing",
  "text-transform",
  "text-indent",
  "text-align",
  "tab-size",
  "direction",
  "line-height",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
];

const CARET_WIDTH = 2;

function isTextField(el: EventTarget | null): el is TextField {
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(el.type));
}

/** Caret index, or null when text is selected (browsers hide the caret then too). */
function caretIndex(field: TextField): number | null {
  try {
    const { selectionStart, selectionEnd } = field;
    // type="email" exposes no selection API in Chromium: assume the caret is at the end.
    if (selectionStart === null) return field.value.length;
    return selectionStart === selectionEnd ? selectionStart : null;
  } catch {
    return field.value.length;
  }
}

/** Position of `el`'s border box relative to `root`'s padding box, in layout px, after scrolling. */
function offsetWithin(el: HTMLElement, root: HTMLElement): { x: number; y: number } | null {
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = el;
  while (node && node !== root) {
    x += node.offsetLeft;
    y += node.offsetTop;
    const parent = node.offsetParent as HTMLElement | null;
    // offsetLeft is measured from the offsetParent's padding edge, so add its border on the way up.
    if (parent && parent !== root) {
      x += parent.clientLeft;
      y += parent.clientTop;
    }
    node = parent;
  }
  if (node !== root) return null;
  for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
    x -= p.scrollLeft;
    y -= p.scrollTop;
  }
  return { x, y };
}

/**
 * The field's border and padding-box size. Not clientLeft/clientWidth: on an <input>, Chromium
 * reports those for the inner text editor (clientLeft came out as the 7px padding, with no border).
 */
function fieldBox(field: TextField, cs: CSSStyleDeclaration) {
  const left = parseFloat(cs.borderLeftWidth) || 0;
  const top = parseFloat(cs.borderTopWidth) || 0;
  const right = parseFloat(cs.borderRightWidth) || 0;
  const bottom = parseFloat(cs.borderBottomWidth) || 0;
  // A textarea's clientWidth is reliable and excludes its scrollbar, which the text wraps beside.
  const width = field instanceof HTMLTextAreaElement ? field.clientWidth : field.offsetWidth - left - right;
  return { left, top, width, height: field.offsetHeight - top - bottom };
}

/** Caret position inside the field's border box (before the field's own scroll), plus its height. */
function measureCaret(field: TextField, index: number) {
  const cs = getComputedStyle(field);
  const box = fieldBox(field, cs);
  const isArea = field instanceof HTMLTextAreaElement;
  const mirror = document.createElement("div");
  const s = mirror.style;
  for (const name of COPIED_STYLES) s.setProperty(name, cs.getPropertyValue(name));
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  Object.assign(s, {
    position: "absolute",
    top: "0",
    left: "-9999px",
    visibility: "hidden",
    border: "0",
    boxSizing: "content-box",
    overflow: "hidden",
    width: `${box.width - padX}px`,
    whiteSpace: isArea ? "pre-wrap" : "pre",
    overflowWrap: isArea ? "break-word" : "normal",
  });
  if (!isArea) {
    // A single-line input centres its line vertically; a line-height of the full box does the same.
    const h = box.height - padY;
    s.height = `${h}px`;
    s.lineHeight = `${h}px`;
  }
  mirror.textContent = field.value.slice(0, index);
  // The rest of the text stays in so wrapping matches; the span starts exactly at the caret.
  const marker = document.createElement("span");
  marker.textContent = field.value.slice(index) || ".";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const firstLine = marker.getClientRects()[0];
  // offsetLeft/Top are from the mirror's padding edge, which sits at the field's border.
  const result = {
    x: box.left + marker.offsetLeft,
    y: box.top + marker.offsetTop,
    h: firstLine ? firstLine.height : marker.offsetHeight,
    box,
  };
  mirror.remove();
  return result;
}

type Box = { left: number; top: number; width: number; height: number };

/** Whether the caret box is inside the field and every clipping ancestor (e.g. a scrolled window body). */
function isVisible(field: TextField, fieldPadding: Box, root: HTMLElement, x: number, y: number, h: number) {
  for (let el: HTMLElement | null = field; el && el !== root; el = el.parentElement) {
    if (el !== field && getComputedStyle(el).overflow === "visible") continue;
    const pos = offsetWithin(el, root);
    if (!pos) return false;
    const pad = el === field ? fieldPadding : { left: el.clientLeft, top: el.clientTop, width: el.clientWidth, height: el.clientHeight };
    const left = pos.x + pad.left;
    const top = pos.y + pad.top;
    if (x < left - 1 || x > left + pad.width + 1 || y < top - 1 || y + h > top + pad.height + 1) return false;
  }
  return true;
}

export function SoftCaret({ rootRef }: { rootRef: RefObject<HTMLElement> }) {
  const caretRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const caret = caretRef.current;
    if (!root || !caret) return;

    let frame = 0;
    let field: TextField | null = null;
    let measuredKey = "";
    let local: ReturnType<typeof measureCaret> = { x: 0, y: 0, h: 0, box: { left: 0, top: 0, width: 0, height: 0 } };
    let drawnKey = "";

    const hide = () => {
      caret.style.display = "none";
      drawnKey = "";
    };

    const tick = () => {
      frame = requestAnimationFrame(tick);
      if (!field) return;
      const index = caretIndex(field);
      if (index === null || !document.hasFocus()) return hide();

      const key = `${field.offsetWidth}|${field.clientWidth}|${index}|${field.value}`;
      if (key !== measuredKey) {
        local = measureCaret(field, index);
        measuredKey = key;
      }
      const pos = offsetWithin(field, root);
      if (!pos) return hide();
      const x = pos.x + local.x - field.scrollLeft;
      const y = pos.y + local.y - field.scrollTop;

      const next = `${x}|${y}|${local.h}`;
      if (next === drawnKey) return;
      drawnKey = next;
      if (!isVisible(field, local.box, root, x, y, local.h)) {
        caret.style.display = "none";
        return;
      }
      caret.style.display = "block";
      caret.style.left = `${x - CARET_WIDTH / 2}px`;
      caret.style.top = `${y}px`;
      caret.style.height = `${local.h}px`;
      // Restart the blink so the caret is solid while it moves, like a native one.
      caret.style.animation = "none";
      void caret.offsetWidth;
      caret.style.animation = "";
    };

    const stop = () => {
      field = null;
      cancelAnimationFrame(frame);
      frame = 0;
      hide();
    };

    const start = (target: EventTarget | null) => {
      if (!isTextField(target)) return;
      field = target;
      measuredKey = "";
      caret.style.width = `${CARET_WIDTH}px`;
      caret.style.background = getComputedStyle(target).color;
      frame = requestAnimationFrame(tick);
    };

    const onFocusIn = (e: FocusEvent) => {
      stop();
      start(e.target);
    };

    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", stop);
    if (root.contains(document.activeElement)) start(document.activeElement);
    return () => {
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", stop);
      stop();
    };
  }, [rootRef]);

  return <span ref={caretRef} className="retro-soft-caret" aria-hidden="true" style={{ display: "none" }} />;
}
