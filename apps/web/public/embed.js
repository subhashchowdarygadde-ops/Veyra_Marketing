/* global document, window */
/*
 * VEYRA Marketing form embed. Usage:
 *   <div data-veyra-form="PUBLIC_KEY"></div>
 *   <script src="https://<your VEYRA address>/embed.js" async></script>
 * No frames, and it sets no cookies (it reads the tracking snippet's visitor id if there is one). Text from the form is set with textContent only, never as HTML.
 * The API answers only for sites listed on the form (CORS and a server-side origin check).
 */
(function () {
  "use strict";
  var script = document.currentScript;
  var base = script ? new URL(script.src).origin : "";
  var UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];

  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]);
    if (text) e.textContent = text;
    return e;
  }

  function request(method, path, body) {
    return fetch(base + "/api/v1" + path, {
      method: method,
      mode: "cors",
      credentials: "omit",
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      return res.json().then(function (json) {
        if (!res.ok) throw (json && json.error) || { message: "Something went wrong. Try again." };
        return json.data;
      });
    });
  }

  /** The visitor id of the VEYRA tracking snippet (t.js), set only when the visitor allowed tracking. */
  function visitorId() {
    var m = document.cookie.match(/(?:^|;\s*)_vm_aid=([A-Za-z0-9_-]{16,64})/);
    return m ? m[1] : undefined;
  }

  function render(root, key, form) {
    var shownAt = Date.now();
    root.textContent = "";
    var f = el("form", { class: "veyra-form", novalidate: "", "aria-label": form.title || "Sign-up form" });
    if (form.title) f.appendChild(el("h3", { class: "veyra-form-title" }, form.title));
    if (form.description) f.appendChild(el("p", { class: "veyra-form-description" }, form.description));
    var alert = el("div", { class: "veyra-form-alert", role: "alert" });
    f.appendChild(alert);
    var inputs = {};
    var errors = {};
    var wraps = [];
    var step = 0;
    var steps =
      Math.max.apply(
        null,
        [0].concat(
          form.fields.map(function (x) {
            return x.step || 0;
          }),
        ),
      ) + 1;
    var progress = el("p", { class: "veyra-form-step", "aria-live": "polite" });
    if (steps > 1) f.appendChild(progress);

    form.fields.forEach(function (field) {
      var id = "veyra-" + key + "-" + field.id;
      var wrap = el("div", { class: "veyra-field veyra-field-" + field.type });
      var label = field.label + (field.required ? " *" : "");
      if (field.type === "consent" || field.type === "checkbox") {
        var l = el("label", { for: id });
        var box = el("input", { type: "checkbox", id: id, name: field.id });
        l.appendChild(box);
        l.appendChild(document.createTextNode(" " + (field.consent_text || label)));
        wrap.appendChild(l);
        inputs[field.id] = function () {
          return box.checked;
        };
      } else if (field.type === "radio" || field.type === "checkboxes") {
        var fs = el("fieldset");
        fs.appendChild(el("legend", null, label));
        var boxes = [];
        (field.options || []).forEach(function (o, i) {
          var ol = el("label");
          var b = el("input", {
            type: field.type === "radio" ? "radio" : "checkbox",
            name: id,
            value: o.value,
            id: id + "-" + i,
          });
          boxes.push(b);
          ol.appendChild(b);
          ol.appendChild(document.createTextNode(" " + o.label));
          fs.appendChild(ol);
        });
        wrap.appendChild(fs);
        inputs[field.id] = function () {
          var chosen = boxes
            .filter(function (b) {
              return b.checked;
            })
            .map(function (b) {
              return b.value;
            });
          return field.type === "radio" ? chosen[0] || "" : chosen;
        };
      } else {
        wrap.appendChild(el("label", { for: id }, label));
        var input;
        if (field.type === "textarea") input = el("textarea", { id: id, name: field.id, rows: "4" });
        else if (field.type === "select") {
          input = el("select", { id: id, name: field.id });
          input.appendChild(el("option", { value: "" }, "Choose…"));
          (field.options || []).forEach(function (o) {
            input.appendChild(el("option", { value: o.value }, o.label));
          });
        } else
          input = el("input", {
            id: id,
            name: field.id,
            type: field.type === "email" ? "email" : field.type === "phone" ? "tel" : "text",
            autocomplete: field.type === "email" ? "email" : field.type === "phone" ? "tel" : null,
          });
        if (field.placeholder) input.setAttribute("placeholder", field.placeholder);
        wrap.appendChild(input);
        if (field.help) wrap.appendChild(el("small", null, field.help));
        inputs[field.id] = function () {
          return input.value;
        };
      }
      var err = el("span", { class: "veyra-field-error", role: "alert" });
      wrap.appendChild(err);
      errors[field.id] = err;
      wraps.push({ field: field, wrap: wrap });
      f.appendChild(wrap);
    });

    function current() {
      var values = {};
      for (var id in inputs) values[id] = inputs[id]();
      return values;
    }
    // Same rule as the API (forms domain, isShown): a condition on an earlier choice field.
    function shown(field, values) {
      if (!field.show_if) return true;
      var v = values[field.show_if.field];
      var given = Array.isArray(v) ? v.map(String) : v === undefined || v === null ? [] : [String(v)];
      return field.show_if.values.some(function (x) {
        return given.indexOf(x) >= 0;
      });
    }
    function refresh() {
      var values = current();
      wraps.forEach(function (w) {
        w.wrap.hidden = (w.field.step || 0) !== step || !shown(w.field, values);
      });
      progress.textContent =
        "Step " +
        (step + 1) +
        " of " +
        steps +
        (form.step_titles && form.step_titles[step] ? ": " + form.step_titles[step] : "");
      button.textContent = step === steps - 1 ? form.submit_label : "Next";
      back.hidden = step === 0;
    }
    function isEmpty(v) {
      return v === "" || v === false || v === undefined || (Array.isArray(v) && v.length === 0);
    }

    // Honeypot: hidden from people; bots fill it in.
    var hpWrap = el("div", {
      "aria-hidden": "true",
      style: "position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden",
    });
    var hp = el("input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off" });
    hpWrap.appendChild(hp);
    f.appendChild(hpWrap);
    var back = el("button", { type: "button", class: "veyra-form-back" }, "Back");
    back.addEventListener("click", function () {
      step = Math.max(0, step - 1);
      refresh();
    });
    f.appendChild(back);
    var button = el("button", { type: "submit", class: "veyra-form-submit" }, form.submit_label);
    f.appendChild(button);
    f.addEventListener("change", refresh);
    refresh();

    f.addEventListener("submit", function (e) {
      e.preventDefault();
      alert.textContent = "";
      for (var k in errors) errors[k].textContent = "";
      var all = current();
      if (step < steps - 1) {
        var ok = true;
        wraps.forEach(function (w) {
          if (!w.wrap.hidden && w.field.required && isEmpty(all[w.field.id])) {
            errors[w.field.id].textContent =
              w.field.type === "consent" ? "Tick the box to continue" : "This field is required";
            ok = false;
          }
        });
        if (ok) {
          step += 1;
          refresh();
        }
        return;
      }
      var values = {};
      wraps.forEach(function (w) {
        if (shown(w.field, all)) values[w.field.id] = all[w.field.id];
      });
      var params = new URLSearchParams(window.location.search);
      var utm = {};
      UTM.forEach(function (k) {
        if (params.get(k)) utm[k] = params.get(k).slice(0, 200);
      });
      button.disabled = true;
      request("POST", "/public/forms/" + encodeURIComponent(key) + "/submit", {
        values: values,
        utm: utm,
        page_url: window.location.href.slice(0, 2000),
        _hp: hp.value || undefined,
        elapsed_ms: Date.now() - shownAt,
        anonymous_id: visitorId(),
      })
        .then(function (res) {
          if (res.redirect_url && res.status === "accepted") return window.location.assign(res.redirect_url);
          root.textContent = "";
          root.appendChild(el("p", { class: "veyra-form-success", role: "status" }, res.message));
        })
        .catch(function (err) {
          button.disabled = false;
          alert.textContent = err.message || "Something went wrong. Try again.";
          var firstStep = null;
          (err.details || []).forEach(function (d) {
            if (d.field && errors[d.field]) {
              errors[d.field].textContent = d.message;
              wraps.forEach(function (w) {
                if (w.field.id === d.field && firstStep === null) firstStep = w.field.step || 0;
              });
            }
          });
          if (firstStep !== null && firstStep !== step) {
            step = firstStep;
            refresh();
          }
        });
    });
    root.appendChild(f);
  }

  function mount(root) {
    if (root.getAttribute("data-veyra-mounted")) return;
    root.setAttribute("data-veyra-mounted", "1");
    var key = root.getAttribute("data-veyra-form");
    if (!/^[A-Za-z0-9_-]{16,40}$/.test(key || "")) return;
    request("GET", "/public/forms/" + encodeURIComponent(key))
      .then(function (form) {
        render(root, key, form);
      })
      .catch(function (err) {
        // A site that is not allowed gets no CORS answer, which the browser reports as a network error.
        root.textContent =
          err instanceof Error ? "This form is not available." : err.message || "This form is not available.";
      });
  }

  function init() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-veyra-form]"), mount);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
