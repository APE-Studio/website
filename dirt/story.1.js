/* Dirt story page (APE-Studio/ape-brain#120).
 * Reveals chapter copy and phones as they arrive, and counts the roll readout
 * from 0° to 20° as the climb chapter scrolls past. Does nothing under
 * prefers-reduced-motion: the page then shows everything, at 20°. */
(function () {
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var root = document.documentElement;

  function showAll() {
    document.querySelectorAll(".beat, .phone").forEach(function (el) { el.classList.add("is-in"); });
  }

  if (reduce || !("IntersectionObserver" in window)) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showAll);
    else showAll();
    return;
  }

  function start() {
    root.classList.add("og-motion");
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add("is-in");
          io.unobserve(e.target);
        }
      });
    }, { rootMargin: "0px 0px -12% 0px", threshold: 0.05 });
    document.querySelectorAll(".beat, .phone").forEach(function (el) { io.observe(el); });

    // The roll readout follows the climb.
    var tilt = document.querySelector(".tilt");
    if (!tilt) return;
    var num = tilt.querySelector(".tilt-num");
    var horizon = tilt.querySelector(".tilt-horizon");
    var target = parseInt(num.getAttribute("data-tilt-to"), 10) || 20;
    var last = -1, queued = false;

    function update() {
      queued = false;
      var r = tilt.getBoundingClientRect();
      var vh = window.innerHeight || root.clientHeight;
      // 0 when the readout enters at the bottom, 1 when it reaches 40% from the top.
      var p = (vh - r.top) / (vh * 0.6);
      p = Math.max(0, Math.min(1, p));
      var v = Math.round(p * target);
      if (v === last) return;
      last = v;
      num.textContent = v;
      horizon.style.transform = "rotate(" + (p * target) + "deg)";
    }
    function onScroll() {
      if (!queued) { queued = true; requestAnimationFrame(update); }
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    update();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
