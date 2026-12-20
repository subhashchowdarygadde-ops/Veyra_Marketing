/* global document, window */
/*
 * VEYRA Marketing website tracking. Usage (Settings › Website tracking gives the exact lines):
 *   <script src="https://<your VEYRA address>/t.js" data-key="vms_…" data-consent="opt_in" async></script>
 *   then, from the site's own consent banner:  veyra("consent", "granted")  or  veyra("consent", "denied")
 *   and for custom events:                     veyra("track", "trial_started", { plan: "pro" })
 *
 * - opt_in (the default): nothing is sent and no cookie is set until veyra("consent", "granted").
 * - opt_out: events are sent until veyra("consent", "denied"). Use only where the law allows it.
 * - Browsers with Global Privacy Control or Do Not Track on are never tracked.
 * - The only cookie is _vm_aid, a random visitor id, set once tracking is allowed and removed when
 *   consent is withdrawn. VEYRA forms on the same site send it so the visitor's earlier page views
 *   join the contact's timeline.
 * - Query strings are not kept, only the page's path, title, referring site and UTM tags.
 */
(function () {
  "use strict";
  var script = document.currentScript;
  if (!script) return;
  var key = script.getAttribute("data-key");
  var mode = script.getAttribute("data-consent") === "opt_out" ? "opt_out" : "opt_in";
  var endpoint = new URL(script.src).origin + "/api/v1/public/collect/" + encodeURIComponent(key || "");
  var COOKIE = "_vm_aid";
  var STORE = "veyra_consent";
  var queue = [];
  var timer = null;

  var refused =
    navigator.globalPrivacyControl === true || navigator.doNotTrack === "1" || window.doNotTrack === "1";

  function stored() {
    try {
      return window.localStorage.getItem(STORE);
    } catch {
      return null;
    }
  }
  function store(v) {
    try {
      if (v) window.localStorage.setItem(STORE, v);
      else window.localStorage.removeItem(STORE);
    } catch {
      /* storage blocked: consent lasts for this page only */
    }
  }
  var consent = stored(); // "granted" | "denied" | null

  function allowed() {
    if (refused || !key) return false;
    return mode === "opt_in" ? consent === "granted" : consent !== "denied";
  }

  function cookieAttrs() {
    return (
      "; path=/; max-age=" +
      60 * 60 * 24 * 365 +
      "; samesite=lax" +
      (window.location.protocol === "https:" ? "; secure" : "")
    );
  }
  function visitor() {
    var m = document.cookie.match(/(?:^|;\s*)_vm_aid=([A-Za-z0-9_-]{16,64})/);
    if (m) return m[1];
    var bytes = new Uint8Array(18);
    window.crypto.getRandomValues(bytes);
    var id = btoa(String.fromCharCode.apply(null, bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    document.cookie = COOKIE + "=" + id + cookieAttrs();
    return id;
  }
  function forget() {
    document.cookie = COOKIE + "=; path=/; max-age=0";
  }

  function flush() {
    timer = null;
    if (!queue.length || !allowed()) return;
    var events = queue.splice(0, 20);
    var body = { anonymous_id: visitor(), events: events };
    if (consent === "granted") body.consent = "granted";
    fetch(endpoint, {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(function () {
      /* tracking never breaks the page */
    });
    if (queue.length) schedule();
  }
  function schedule() {
    if (!timer) timer = window.setTimeout(flush, 300);
  }
  function enqueue(e) {
    if (refused) return;
    queue.push(e);
    if (queue.length > 50) queue.shift();
    if (allowed()) schedule();
  }

  function pageView() {
    enqueue({
      type: "page_view",
      url: window.location.origin + window.location.pathname + window.location.search,
      title: document.title.slice(0, 500),
      referrer: document.referrer ? document.referrer.slice(0, 2000) : undefined,
    });
  }

  function api(cmd, a, b) {
    if (cmd === "consent") {
      consent = a === "granted" ? "granted" : a === "denied" ? "denied" : null;
      store(consent);
      if (consent === "denied") {
        queue = [];
        forget();
      } else schedule();
    } else if (cmd === "track" && typeof a === "string") {
      enqueue({ type: "event", name: a, properties: b && typeof b === "object" ? b : undefined });
    } else if (cmd === "page") {
      pageView();
    }
  }

  // Calls made before the script loaded: window.veyra = window.veyra || function(){(veyra.q=veyra.q||[]).push(arguments)}
  var early = (window.veyra && window.veyra.q) || [];
  window.veyra = api;
  pageView();
  for (var i = 0; i < early.length; i++) api.apply(null, early[i]);
  window.addEventListener("pagehide", flush);
  // Single-page apps: count client-side navigations.
  var push = window.history.pushState;
  window.history.pushState = function () {
    var r = push.apply(this, arguments);
    pageView();
    return r;
  };
  window.addEventListener("popstate", pageView);
})();
