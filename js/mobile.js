// =====================================================================
// mobile.js
// ---------------------------------------------------------------------
// Everything that is only meaningful on small screens lives here:
//
//   * the breakpoint predicate (`isMobile`)
//   * the `data-mobile-view` body-attribute helpers used by CSS to choose
//     which of the three panes (sidebar / notes-list / editor) is visible
//   * the bottom tab bar (rendering + click wiring)
//   * the two touch gestures: edge-swipe-to-go-back on the editor pane
//     and swipe-to-reveal-actions on each note row
//
// Keeping all of this in one module makes the desktop layout code in
// main.js / ui.js easier to follow, and gives a single place to look
// when the mobile UX needs to change.
// =====================================================================

// CSS media query string. Kept in one place so we never typo it.
// Must match the breakpoint used inside css/responsive.css.
const MOBILE_BREAKPOINT = '(max-width: 720px)';

// Body attribute that CSS reads to decide which pane is foregrounded on
// mobile. Possible values: 'list' | 'sidebar' | 'editor'. Absent on desktop.
const MOBILE_VIEW_ATTR = 'data-mobile-view';

// ---------------------------------------------------------------------
// Predicate
// ---------------------------------------------------------------------

/** Returns true when the viewport currently matches the mobile breakpoint. */
export function isMobile() {
  return window.matchMedia(MOBILE_BREAKPOINT).matches;
}

// ---------------------------------------------------------------------
// View attribute helpers
// ---------------------------------------------------------------------
// Each `setMobileView` call is a no-op on desktop, so callers can use
// these helpers unconditionally and not pollute their logic with
// `if (isMobile()) ...` guards.

/**
 * Switch which mobile pane is foregrounded. No-op on desktop so that
 * desktop callers don't need to gate the call with `isMobile()`.
 */
export function setMobileView(view) {
  if (!isMobile()) return;
  document.body.setAttribute(MOBILE_VIEW_ATTR, view);
}

/** Returns the current mobile pane, defaulting to 'list'. */
export function getMobileView() {
  return document.body.getAttribute(MOBILE_VIEW_ATTR) || 'list';
}

/**
 * Remove the mobile-view attribute entirely. Called on resize once the
 * viewport grows past the mobile breakpoint, so the desktop layout
 * (3-pane grid) shows all panes simultaneously.
 */
export function clearMobileView() {
  document.body.removeAttribute(MOBILE_VIEW_ATTR);
}

/**
 * Cycle the sidebar-toggle button's mobile behaviour:
 *   editor → list, list → sidebar, sidebar → list.
 * Desktop has its own toggle (collapse class) handled in main.js.
 */
export function cycleSidebarPanel() {
  const cur = getMobileView();
  const next = cur === 'editor' ? 'list' : cur === 'list' ? 'sidebar' : 'list';
  document.body.setAttribute(MOBILE_VIEW_ATTR, next);
}

// ---------------------------------------------------------------------
// Bottom tab bar
// ---------------------------------------------------------------------

/**
 * Update the active state of each bottom tab to reflect what the user
 * is currently looking at. Called from main.js after every render.
 *
 * The 'new' tab is an action button (creates a note) so it is never
 * shown active. 'browse' lights up only when the sidebar pane is in
 * the foreground.
 */
export function renderBottomTabs(currentView) {
  const mobileView = getMobileView();
  document.querySelectorAll('.bottom-tab').forEach((btn) => {
    const tab = btn.dataset.tab;
    let active = false;
    if (tab === 'browse') {
      active = mobileView === 'sidebar';
    } else if (tab === 'new') {
      active = false;
    } else if (tab === 'all') {
      active = mobileView === 'list' && currentView === 'all';
    } else if (tab === 'favorites') {
      active = mobileView === 'list' && currentView === 'favorites';
    }
    btn.classList.toggle('active', active);
  });
}

/**
 * Install a single click handler on every bottom-tab button. The caller
 * receives the tab name ('all' | 'favorites' | 'browse' | 'new') and
 * decides what to do with it — keeping the cross-cutting save/render
 * concerns in main.js where state lives.
 */
export function wireBottomTabs(onTabClick) {
  document.querySelectorAll('.bottom-tab').forEach((btn) => {
    btn.addEventListener('click', () => onTabClick(btn.dataset.tab));
  });
}

// ---------------------------------------------------------------------
// Edge-swipe gesture on the editor pane
// ---------------------------------------------------------------------

/**
 * Detect a left-edge swipe on the editor pane and call `onBack` when
 * the user releases past the threshold. Mimics the iOS / Android system
 * gesture for "back".
 *
 * Why an edge gesture (instead of swipe-anywhere): the editor is a
 * scrollable, tappable surface — interpreting any rightward drag as a
 * navigation gesture would conflict with selecting text or scrolling.
 * Limiting to the leftmost 28px reserves the gesture from accidental
 * use without needing a dedicated handle.
 *
 * The handler also moves the pane visually during the drag for
 * feedback, then animates it back to rest on release regardless of
 * whether the swipe completed.
 */
export function attachEditorEdgeSwipe(pane, onBack) {
  if (!pane) return;

  // Per-gesture state. Reset on every touchstart.
  let startX = 0;
  let startY = 0;
  let started = false;   // touchstart accepted (single touch, near left edge)
  let swiping = false;   // axis-locked horizontal drag in progress

  pane.addEventListener('touchstart', (e) => {
    // Multi-touch (pinch-zoom etc.) and desktop mouse events are ignored.
    if (!isMobile() || e.touches.length !== 1) {
      started = false;
      return;
    }
    const x = e.touches[0].clientX;
    // Only accept the gesture if it begins inside the left-edge gutter.
    if (x > 28) { started = false; return; }
    started = true;
    swiping = false;
    startX = x;
    startY = e.touches[0].clientY;
  }, { passive: true });

  pane.addEventListener('touchmove', (e) => {
    if (!started) return;
    const t = e.touches[0];
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;

    // Axis-lock: if the user is actually scrolling vertically, abandon
    // the gesture so the page can scroll naturally.
    if (!swiping) {
      if (Math.abs(dy) > 15 && Math.abs(dy) > Math.abs(dx)) {
        started = false;
        return;
      }
      // Require a small horizontal commitment before treating as a swipe.
      if (dx > 15) swiping = true;
    }
    if (swiping) {
      // Visual feedback: translate + fade. Cap translation so the pane
      // never slides fully off — it should look like a peel, not a drop.
      pane.style.transform = `translateX(${Math.min(dx, 200)}px)`;
      pane.style.opacity = String(Math.max(0.4, 1 - dx / 400));
      // Block the browser's default scroll while we own the gesture.
      if (e.cancelable) e.preventDefault();
    }
  }, { passive: false });

  // Shared finish handler for both touchend and touchcancel.
  const finish = (e) => {
    if (!started) return;
    const endX = (e.changedTouches && e.changedTouches[0] && e.changedTouches[0].clientX) || startX;
    const dx = endX - startX;

    // Animate the pane back to rest. We always run this — if the swipe
    // succeeded, the parent will re-render and the inline transform will
    // be discarded; if it failed, the pane snaps back into place.
    pane.style.transition = 'transform 160ms ease, opacity 160ms ease';
    pane.style.transform = '';
    pane.style.opacity = '';
    setTimeout(() => { pane.style.transition = ''; }, 180);

    // 80px is the commit threshold — short enough to feel responsive,
    // long enough that an idle finger drift won't trigger navigation.
    if (swiping && dx > 80) onBack();

    started = false;
    swiping = false;
  };

  pane.addEventListener('touchend', finish);
  pane.addEventListener('touchcancel', finish);
}

// ---------------------------------------------------------------------
// Swipe-to-reveal on each note row
// ---------------------------------------------------------------------

/**
 * Wire a left-swipe gesture on a single note row that reveals action
 * buttons (favorite / delete, or restore / purge for trashed notes)
 * underneath the row. A right-swipe on an open row closes it. A plain
 * tap (no horizontal drag) calls `onTap`.
 *
 *   li     — the <li> that contains both the action layer and the inner
 *            row. Receives the 'swipe-open' class when actions are visible.
 *   inner  — the foreground element (`.note-item-inner`) we translate.
 *   onTap  — invoked when the user taps without swiping.
 *
 * Why this lives in mobile.js: the gesture is touch-only and only useful
 * on small screens. Desktop users get drag-and-drop and the editor
 * toolbar buttons instead.
 */
export function attachNoteItemSwipe(li, inner, onTap) {
  // Per-gesture state.
  let startX = 0;
  let startY = 0;
  let currentDx = 0;
  let swiping = false;     // gesture is committed as a horizontal swipe
  let axisLocked = false;  // axis decision has been made for this gesture
  let moved = false;       // any horizontal movement happened (used to swallow click)

  // How far the user must drag to commit to the open state on release.
  const THRESHOLD_OPEN = 60;
  // Maximum reveal distance — matches the action layer width in CSS.
  const MAX = 128;

  function setTranslate(px) {
    inner.style.transform = `translateX(${px}px)`;
  }

  li.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    currentDx = 0;
    swiping = false;
    axisLocked = false;
    moved = false;
  }, { passive: true });

  li.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;

    // Axis-lock once the finger has moved 10px in either direction.
    // If the move is more vertical than horizontal, give up and let the
    // list scroll. Otherwise commit to a horizontal swipe.
    if (!axisLocked) {
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
        axisLocked = true;
        if (Math.abs(dy) > Math.abs(dx)) {
          swiping = false;
          return;
        }
        swiping = true;
        li.classList.add('swiping');
      } else {
        return;
      }
    }
    if (!swiping) return;

    moved = true;

    // If the row is already open, the drag offset is added to the open
    // position. We clamp into [-MAX, 0] so the user can drag right to
    // close but never push the row past either extreme.
    const wasOpen = li.classList.contains('swipe-open');
    let target = (wasOpen ? -MAX : 0) + dx;
    target = Math.max(-MAX, Math.min(0, target));
    currentDx = target;
    setTranslate(target);

    // Block the browser's vertical scroll while we own the gesture.
    if (e.cancelable) e.preventDefault();
  }, { passive: false });

  const finishSwipe = () => {
    if (!swiping) return;
    li.classList.remove('swiping');
    // Drop the inline transform — `swipe-open` styling takes over.
    inner.style.transform = '';
    if (currentDx < -THRESHOLD_OPEN) {
      li.classList.add('swipe-open');
    } else {
      li.classList.remove('swipe-open');
    }
    swiping = false;
  };

  li.addEventListener('touchend', finishSwipe);
  li.addEventListener('touchcancel', finishSwipe);

  li.addEventListener('click', (e) => {
    // After a swipe, mobile browsers still synthesize a click. Swallow it
    // so we don't accidentally select the note we just opened/closed.
    if (moved) {
      moved = false;
      e.preventDefault();
      return;
    }
    // First tap on an open row: just close it. Don't navigate.
    if (li.classList.contains('swipe-open')) {
      li.classList.remove('swipe-open');
      return;
    }
    // Action buttons have their own listeners (and stopPropagation).
    if (e.target.closest('.note-swipe-actions')) return;
    onTap();
  });
}
