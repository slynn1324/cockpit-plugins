(function () {
  function apply() {
    var s = "auto";
    try { s = window.localStorage.getItem("shell:style") || "auto"; } catch (e) {}
    var dark = s === "dark" || (s === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("pf-v6-theme-dark", dark);
  }
  apply();
  window.addEventListener("storage", apply);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply);
})();
