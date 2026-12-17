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
  var PAGES = ["/", "/bob/", "/offroad-gauges/", "/baby-bump/", "/pickleball/", "/smart-ass/", "/pott/app/",
               "/offroad-gauges/planner/",
               "/offroad-gauges/blog/",
               "/offroad-gauges/blog/easy-4x4-trails-moab/",
               "/offroad-gauges/blog/colorado-4x4-passes-open/",
               "/offroad-gauges/blog/how-to-read-mvum/",
               "/offroad-gauges/blog/offroad-maps-no-signal/",
               "/offroad-gauges/trails/utah/",
               "/offroad-gauges/trails/utah/chicken-corners/",
               "/offroad-gauges/trails/utah/fins-and-things/",
               "/offroad-gauges/trails/utah/gemini-bridges/",
               "/offroad-gauges/trails/utah/hells-revenge/",
               "/offroad-gauges/trails/utah/metal-masher/",
               "/offroad-gauges/trails/utah/poison-spider-mesa/",
               "/offroad-gauges/trails/utah/shafer-trail/",
               "/offroad-gauges/trails/utah/white-rim-road/"];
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
