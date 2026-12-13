/* Sticky download button for app pages.
 * Reads the store links from its own <script> tag:
 *   data-ios="https://apps.apple.com/app/id..."   (App Store link)
 *   data-android="https://play.google.com/..."    (Play link; leave out until live)
 * iPhone/iPad visitors get the App Store button, Android visitors the Google
 * Play button. Anyone else (desktop), or an Android visitor on an iOS-only
 * app, gets nothing. It appears once the page's own store badge has scrolled
 * away and hides again while a badge is on screen. The tap is counted by
 * visits.1.js like any other store link. Nothing is stored. */
(function () {
  var me = document.currentScript;
  if (!me) return;
  var ua = navigator.userAgent || "";
  var isAndroid = /Android/i.test(ua);
  var isApple = /iPhone|iPad|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1); // iPadOS asks for the desktop site
  var url, label, icon;
  if (isAndroid) {
    url = me.getAttribute("data-android");
    label = "Get it on Google Play";
    icon = "M5 3.2v17.6c0 .5.55.8.97.55l14.2-8.8a.65.65 0 0 0 0-1.1L5.97 2.65A.64.64 0 0 0 5 3.2z";
  } else if (isApple) {
    url = me.getAttribute("data-ios");
    label = "Download on the App Store";
    icon = "M12 3v11m0 0l-4.5-4.5M12 14l4.5-4.5M5 19h14";
  }
  if (!url) return;

  function build() {
    var NS = "http://www.w3.org/2000/svg";
    var wrap = document.createElement("div");
    wrap.className = "sd";
    var a = document.createElement("a");
    a.className = "sd-btn";
    a.href = url;
    a.rel = "noopener";
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    var p = document.createElementNS(NS, "path");
    p.setAttribute("d", icon);
    if (isAndroid) { p.setAttribute("fill", "currentColor"); }
    else { p.setAttribute("fill", "none"); p.setAttribute("stroke", "currentColor");
           p.setAttribute("stroke-width", "2.2"); p.setAttribute("stroke-linecap", "round");
           p.setAttribute("stroke-linejoin", "round"); }
    svg.appendChild(p);
    a.appendChild(svg);
    a.appendChild(document.createTextNode(label));
    wrap.appendChild(a);
    document.body.appendChild(wrap);
    document.body.classList.add("sd-pad");

    var badges = document.querySelectorAll(".store");
    if (!("IntersectionObserver" in window) || !badges.length) { wrap.classList.add("sd-on"); return; }
    var seen = new Map();
    function update() {
      var any = false;
      seen.forEach(function (v) { if (v) any = true; });
      wrap.classList.toggle("sd-on", !any);
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { seen.set(e.target, e.isIntersecting); });
      update();
    });
    badges.forEach(function (b) { seen.set(b, true); io.observe(b); });
  }

  var css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/sticky-download.1.css";
  document.head.appendChild(css);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();
