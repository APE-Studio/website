/* Visit counter for apestudios.app (APE-Studio/ape-brain#103).
 *
 * Counts, per day: page views, visits that came from outside the site (with
 * the other site's host name only), and clicks on App Store / Google Play
 * buttons. Nothing is stored on the device: no cookie, no storage, no id.
 * Only the page's path from the list below is sent (a new page must also be added to `site_hit`
 * in the Pott repo), never the URL's query or
 * #fragment. What is counted is explained at https://apestudios.app/privacy/.
 * Off for local previews, ?notrack, automated browsers, and browsers that
 * send Global Privacy Control or Do Not Track. */
(function () {
  var END = "https://ljjxnjqsggaavlqezobv.supabase.co/functions/v1/site-hit";
  var PAGES = ["/", "/bob/", "/dirt/", "/baby-bump/", "/pickleball/", "/smart-ass/", "/pott/app/",
               "/dirt/planner/",
               "/dirt/blog/",
               "/dirt/blog/easy-4x4-trails-moab/",
               "/dirt/blog/colorado-4x4-passes-open/",
               "/dirt/blog/how-to-read-mvum/",
               "/dirt/blog/offroad-maps-no-signal/",
               "/dirt/blog/first-offroad-trip-checklist/",
               "/dirt/blog/offroad-tire-pressure/",
               "/dirt/blog/4h-vs-4l/",
               "/dirt/blog/how-to-drive-steep-hills-offroad/",
               "/dirt/blog/4x4-water-crossing/",
               "/dirt/blog/stuck-in-sand-or-mud/",
  "/dirt/blog/how-to-drive-4x4-in-snow/",
  "/dirt/blog/rock-crawling-for-beginners/",
  "/dirt/blog/offroad-trail-etiquette/",
  "/dirt/blog/all-terrain-vs-mud-terrain-tires/",
  "/dirt/blog/locking-differential-explained/",
  "/dirt/blog/winter-4x4-trails-low-desert/",
  "/dirt/blog/4x4-trail-ratings-explained/",
  "/dirt/blog/free-camping-blm-land/",
  "/dirt/blog/awd-vs-4wd-offroad/",
  "/dirt/blog/fix-flat-tire-on-trail/",
  "/dirt/blog/how-to-use-a-winch/",
  "/dirt/blog/how-to-drive-sand-dunes/",
  "/dirt/blog/long-4x4-trails-multi-day/",
  "/dirt/blog/offroad-recovery-gear/",
  "/dirt/blog/broken-down-offroad-what-to-do/",
  "/dirt/blog/how-to-drive-washboard-roads/",
  "/dirt/blog/flash-floods-wet-clay-roads/",
  "/dirt/blog/what-is-a-gpx-file/",
               "/dirt/trails/utah/",
               "/dirt/trails/utah/chicken-corners/",
               "/dirt/trails/utah/fins-and-things/",
               "/dirt/trails/utah/gemini-bridges/",
               "/dirt/trails/utah/hells-revenge/",
               "/dirt/trails/utah/metal-masher/",
               "/dirt/trails/utah/poison-spider-mesa/",
               "/dirt/trails/utah/shafer-trail/",
               "/dirt/trails/utah/white-rim-road/"];
  var SITE = /^(www\.)?apestudios\.app$/;

  if (!SITE.test(location.hostname)) return;
  if (/(^|[?&])notrack(=|&|$)/.test(location.search.slice(1))) return;
  if (navigator.webdriver || navigator.globalPrivacyControl === true ||
      navigator.doNotTrack === "1" || window.doNotTrack === "1") return;
  var path = location.pathname;
  if (PAGES.indexOf(path) < 0) return;

  function send(kind, referrer) {
    var data = { path: path, kind: kind };
    if (referrer) data.referrer = referrer;
    var body = JSON.stringify(data);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(END, body)) return;
    } catch (e) { /* fall through */ }
    try {
      fetch(END, { method: "POST", body: body, keepalive: true, credentials: "omit",
                   headers: { "Content-Type": "text/plain" } }).catch(function () {});
    } catch (e) { /* counting never breaks the page */ }
  }

  var from = "";
  try { from = document.referrer ? new URL(document.referrer).hostname : ""; } catch (e) { from = ""; }
  send("view");
  if (!SITE.test(from)) send("visit", from);

  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    var host = "";
    try { host = new URL(a.href, location.href).hostname; } catch (err) { return; }
    if (host === "apps.apple.com") send("app_store");
    else if (host === "play.google.com") send("play_store");
  }, true);
})();
