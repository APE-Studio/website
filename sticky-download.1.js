/* Sticky download button for app pages.
 * Reads the store links from its own <script> tag:
 *   data-ios="https://apps.apple.com/app/id..."   (App Store link)
 *   data-android="https://play.google.com/..."    (Play link; leave out until live)
 * iPhone/iPad visitors get the App Store button, Android visitors the Google
 * Play button. Anyone else (desktop), or an Android visitor on an iOS-only
 * app, gets nothing. It appears once the page's own store badge has scrolled
 * away and hides again while a badge is on screen. The tap is counted by
 * visits.6.js like any other store link. Nothing is stored. */
(function () {
  var me = document.currentScript;
  if (!me) return;
  var ua = navigator.userAgent || "";
  var isAndroid = /Android/i.test(ua);
  var isApple = /iPhone|iPad|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1); // iPadOS asks for the desktop site
  // Official store badges, same ones the page headers use.
  var url, label, badge, cls;
  if (isAndroid) {
    url = me.getAttribute("data-android");
    label = "Get it on Google Play";
    badge = "https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png";
    cls = "sd-play";
  } else if (isApple) {
    url = me.getAttribute("data-ios");
    label = "Download on the App Store";
    badge = "https://tools.applemediaservices.com/api/badges/download-on-the-app-store/black/en-us?size=250x83";
    cls = "sd-apple";
  }
  if (!url) return;

  function build() {
    var wrap = document.createElement("div");
    wrap.className = "sd";
    var a = document.createElement("a");
    a.className = "sd-btn " + cls;
    a.href = url;
    a.rel = "noopener";
    a.setAttribute("aria-label", label);
    var img = document.createElement("img");
    img.src = badge;
    img.alt = label;
    img.decoding = "async";
    a.appendChild(img);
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
