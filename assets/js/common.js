const G29 = (() => {
  // Colours are read from the CSS variables in style.css, so changing the theme there updates every chart.
  const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  const colours = {
    categories: d3.schemeTableau10,
    sequential: d3.interpolateCividis, // colour-blind safe and readable on dark or light backgrounds
  };
  // Re-read the theme colours. The same object is updated in place, so pages that saved
  // `const { colours } = G29` still get the new values after a theme switch.
  function readColours() {
    colours.main = cssVar("--c-main", "#4C78A8");
    colours.highlight = cssVar("--c-highlight", "#E45756");
    colours.muted = cssVar("--c-muted", "#BAB0AC");
  }
  readColours();

  // Number formats: 410884 -> "410,884", 2007387 -> "2M", 0.16 -> "16%"
  const fmt = {
    number: d3.format(","),
    compact: d3.format(".2~s"),
    percent: d3.format(".0%"),
  };

  const CAVEAT_COUNTS = "These are counts, not rates. Larger populations naturally have more hospitalisations.";

  /**
   * Load a cleaned CSV from the data folder. Numbers are converted automatically.
   * Shows a friendly message in `errorTarget` if the file fails to load.
   * @param {string} name  file name without .csv, e.g. "who_age_sex"
   * @param {string} [errorTarget] CSS selector of the chart container
   */
  // Pages inside /pages set <body data-root="../"> so data paths still work. index.html leaves it empty.
  const ROOT = document.body.dataset.root || "";

  async function loadCSV(name, errorTarget) {
    try {
      return await d3.csv(`${ROOT}data/${name}.csv`, d3.autoType);
    } catch (err) {
      console.error(`Could not load data/${name}.csv`, err);
      if (errorTarget) {
        d3.select(errorTarget).text("Sorry, the data for this chart could not be loaded.");
      }
      return [];
    }
  }

  // One shared tooltip element for the whole page.
  const tooltipEl = d3.select("body").append("div")
    .attr("class", "tooltip")
    .attr("role", "status")
    .attr("aria-live", "polite");

  const tooltip = {
    /** Show the tooltip near the mouse. `html` can include <strong> etc. */
    show(event, html) {
      tooltipEl.html(html).style("opacity", 1);
      tooltip.move(event);
    },
    move(event) {
      const pad = 14;
      tooltipEl.style("left", `${event.clientX + pad}px`).style("top", `${event.clientY + pad}px`);
    },
    hide() {
      tooltipEl.style("opacity", 0);
    },
  };

  /** Add the "counts, not rates" note under a chart container. */
  function addCaveat(selector, text = CAVEAT_COUNTS) {
    d3.select(selector).append("p").attr("class", "caveat").text(text);
  }

  /**
   * Build a year <select> with an "All years" option.
   * Calls onChange(year) where year is a number, or null for all years.
   */
  function yearSelect(selector, years, onChange) {
    const id = `${selector.replace(/[^a-z0-9]/gi, "")}-year`;
    const wrap = d3.select(selector);
    wrap.append("label").attr("for", id).text("Year ");
    const select = wrap.append("select").attr("id", id);
    select.selectAll("option")
      .data([null, ...years])
      .join("option")
      .attr("value", (d) => d ?? "all")
      .text((d) => d ?? "All years");
    select.on("change", (event) => {
      const v = event.target.value;
      onChange(v === "all" ? null : +v);
    });
  }

  /**
   * Standard SVG with margins that scales to its container width.
   * Returns { svg, g, width, height } where g is already shifted by the margins.
   */
  function makeSvg(selector, { height = 360, margin = { top: 20, right: 20, bottom: 40, left: 60 } } = {}) {
    const container = d3.select(selector);
    container.selectAll("svg").remove();
    const fullWidth = container.node().getBoundingClientRect().width || 600;
    const width = fullWidth - margin.left - margin.right;
    const innerHeight = height - margin.top - margin.bottom;
    const svg = container.append("svg")
      .attr("viewBox", `0 0 ${fullWidth} ${height}`)
      .attr("width", "100%")
      .attr("role", "img");
    const g = svg.append("g").attr("transform", `translate(${margin.left},${margin.top})`);
    return { svg, g, width, height: innerHeight, margin };
  }

  // Highlight the current page in the nav, based on <body data-page="...">.
  function markCurrentPage() {
    const page = document.body.dataset.page;
    d3.selectAll(".site-nav a").each(function () {
      if (this.dataset.page === page) this.setAttribute("aria-current", "page");
    });
  }
  markCurrentPage();

  /* ---------------- Light / dark theme switch ----------------
     The choice is saved in localStorage, so every page opens in the same theme.
     A small script in each page's <head> applies it before the page paints (no flash).
     Pages redraw on the "resize" event, so we fire one after a switch to recolour the charts. */
  const THEME_KEY = "g29-theme";
  const currentTheme = () => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

  function applyTheme(theme, save) {
    document.documentElement.dataset.theme = theme;
    if (save) {
      try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* private mode: still switches for this page */ }
    }
    readColours();
    const btn = document.querySelector(".theme-toggle");
    if (btn) {
      const next = theme === "light" ? "dark" : "light";
      btn.setAttribute("aria-label", `Switch to ${next} theme`);
      btn.title = `Switch to ${next} theme`;
    }
    window.dispatchEvent(new Event("resize"));
    document.dispatchEvent(new CustomEvent("g29:theme", { detail: theme }));
  }

  function addThemeToggle() {
    const bar = document.querySelector(".site-header .container");
    if (!bar || bar.querySelector(".theme-toggle")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "theme-toggle";
    btn.innerHTML =
      '<svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>' +
      '<svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
    btn.addEventListener("click", () => applyTheme(currentTheme() === "light" ? "dark" : "light", true));
    bar.appendChild(btn);
    applyTheme(currentTheme(), false);
  }
  addThemeToggle();

  /* ---------------- First-visit welcome tour ----------------
     Shows once per browser (saved in localStorage), then can be replayed from the footer or the Home page.
     Each step spotlights one part of the page. Steps whose target is missing on a page are skipped. */
  const TOUR_KEY = "g29-tour-seen";
  const TOUR = [
    { title: "Welcome to Not Just Fatalities",
      text: "Road deaths make the news, but for every person killed about 31 more end up in hospital. This site uses official BITRE data on 410,884 road crash hospitalisations in Australia from 2011 to 2021 to show who is hurt, how, and where." },
    { target: ".site-nav", title: "Follow the story",
      text: "Each page answers one question: Who is hurt, How it happens, Where, and how it changed Over time. About explains where the data comes from." },
    { target: '.site-nav a[data-page="dashboard"]', title: "Explore it yourself",
      text: "The Dashboard puts every chart on one screen. Pick years, road user or sex and everything updates." },
    { target: ".theme-toggle", title: "Light or dark theme",
      text: "Switch between dark and light here. Every page remembers your choice." },
    { target: "main .card .chart", title: "Hover or tap for details",
      text: "Every bar, point and state shows its exact number. Buttons above a chart switch the view. You can also use Tab and Enter." },
    { title: "You're all set",
      text: "These are counts of people, not rates, so bigger states and groups naturally have more cases. You can replay this tour from the bottom of any page." },
  ];

  function startTour() {
    const steps = TOUR.filter((s) => !s.target || document.querySelector(s.target));
    let i = 0;
    const spot = document.createElement("div");
    spot.className = "tour-spot";
    const box = document.createElement("div");
    box.className = "tour-box";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "tour-title");
    document.body.append(spot, box);
    const lastFocus = document.activeElement;

    function close() {
      try { localStorage.setItem(TOUR_KEY, "1"); } catch (e) { /* ignore */ }
      spot.remove();
      box.remove();
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    function onKey(e) {
      if (e.key === "Escape") close();
      if (e.key === "Tab") { // keep keyboard focus inside the tour box
        const btns = [...box.querySelectorAll("button")];
        const at = btns.indexOf(document.activeElement);
        if (e.shiftKey && at <= 0) { e.preventDefault(); btns[btns.length - 1].focus(); }
        else if (!e.shiftKey && at === btns.length - 1) { e.preventDefault(); btns[0].focus(); }
      }
    }
    function place() {
      const step = steps[i];
      const el = step.target && document.querySelector(step.target);
      const pad = 8, gap = 14, vw = window.innerWidth, vh = window.innerHeight;
      if (!el) {
        spot.classList.add("full");
        box.classList.add("center");
        box.style.left = box.style.top = "";
        return;
      }
      spot.classList.remove("full");
      box.classList.remove("center");
      const r = el.getBoundingClientRect();
      Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
      const bw = box.offsetWidth, bh = box.offsetHeight;
      let top = r.bottom + pad + gap;
      if (top + bh > vh - 8) top = Math.max(8, r.top - pad - gap - bh);
      const left = Math.min(Math.max(8, r.left + r.width / 2 - bw / 2), vw - bw - 8);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
    }
    function show(n) {
      i = n;
      const step = steps[i];
      const last = i === steps.length - 1;
      box.innerHTML =
        `<p class="tour-count">${i + 1} of ${steps.length}</p>` +
        `<h2 id="tour-title">${step.title}</h2><p>${step.text}</p>` +
        `<div class="tour-actions">` +
        (last ? "" : '<button type="button" class="tour-skip">Skip tour</button>') +
        (i > 0 ? '<button type="button" class="tour-back">Back</button>' : "") +
        `<button type="button" class="tour-next">${i === 0 ? "Show me around" : last ? "Start exploring" : "Next"}</button></div>`;
      box.querySelector(".tour-next").onclick = () => (last ? close() : show(i + 1));
      const back = box.querySelector(".tour-back");
      if (back) back.onclick = () => show(i - 1);
      const skip = box.querySelector(".tour-skip");
      if (skip) skip.onclick = close;
      const el = step.target && document.querySelector(step.target);
      // Scroll the target just below the sticky header (header items are always in view)
      const header = document.querySelector(".site-header");
      if (el && header && !header.contains(el)) {
        window.scrollBy(0, el.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 24);
      }
      place();
      box.querySelector(".tour-next").focus();
    }
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    show(0);
  }

  // Replay buttons: one in the footer of every page, plus any element with data-tour (Home CTA card).
  const footer = document.querySelector(".site-footer .container");
  if (footer) {
    const replay = document.createElement("button");
    replay.type = "button";
    replay.className = "tour-replay";
    replay.textContent = "Take the tour again";
    replay.dataset.tour = "";
    footer.appendChild(replay);
  }
  document.querySelectorAll("[data-tour]").forEach((b) => b.addEventListener("click", startTour));

  let seen = false;
  try { seen = localStorage.getItem(TOUR_KEY) === "1"; } catch (e) { seen = true; }
  if (!seen) window.addEventListener("load", () => setTimeout(startTour, 500));

  // Keep other open tabs in sync when the theme is switched in one of them.
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_KEY && (event.newValue === "light" || event.newValue === "dark")) applyTheme(event.newValue, false);
  });

  return { colours, fmt, loadCSV, tooltip, addCaveat, yearSelect, makeSvg, CAVEAT_COUNTS, cssVar, startTour };
})();