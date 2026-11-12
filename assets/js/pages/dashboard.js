// Dashboard page: every main chart on one screen. Each chart has its own filters right under its title,
// and a few charts are linked (click a road user to see what they hit, drag the trend to set the key numbers).
// Written with help from Claude (Anthropic) AI and reviewed by Group 29. Patterns follow the D3 v7 docs (d3js.org).
(async function () {
  const { colours, fmt, loadCSV, tooltip, makeSvg } = G29;

  const [yearly, userCp, userAge, ageSex, states, remote, months, fn] = await Promise.all([
    loadCSV("yearly_total", "#chart-trend"),
    loadCSV("how_user_counterparty", "#chart-users"),
    loadCSV("how_user_age", "#chart-age"),
    loadCSV("who_age_sex", "#chart-age"),
    loadCSV("where_state", "#chart-states"),
    loadCSV("where_remoteness", "#chart-remote"),
    loadCSV("trend_month", "#chart-months"),
    loadCSV("who_first_nations", "#chart-fn"),
  ]);

  /* ---------------- Labels and helpers ---------------- */
  const YEARS = d3.range(2011, 2022);
  const SHORT = {
    "Car driver, passenger or unknown position": "Car occupant",
    "Heavy transport driver, passenger or unknown position": "Truck occupant",
    "Pick-up truck or van occupant": "Pick-up or van",
    "Car, pick-up truck or van": "Car, pick-up or van",
    "Fixed or stationary object": "Fixed object",
    "Non-collision transport accident": "No collision",
    "First Nations people": "First Nations",
  };
  const short = (s) => SHORT[s] ?? s;
  const dash = (s) => String(s).replace("-", "–");
  const AGE_ORDER = ["0-7", "8-16", "17-25", "26-39", "40-64", "65-74", "75+"];
  const STATE_NAMES = { ACT: "Australian Capital Territory", NSW: "New South Wales", NT: "Northern Territory", Qld: "Queensland", SA: "South Australia", Tas: "Tasmania", Vic: "Victoria", WA: "Western Australia" };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const days = d3.format(".1f");
  const compact = d3.format(".3~s");
  const signed = (v) => (v > 0 ? "+" : "") + fmt.percent(v);
  const widthOf = (sel) => document.querySelector(sel).getBoundingClientRect().width || 600;
  const word = (m) => (m === "bed_days" ? "bed days" : "hospitalisations");
  const yearText = (y) => (y == null ? "2011–2021" : y);
  const inYear = (y) => (d) => y == null || d.Year === y;
  const USERS = d3.rollups(userCp, (v) => d3.sum(v, (d) => d.Hospitalisations), (d) => d.road_user_group)
    .sort((a, b) => b[1] - a[1]).map((d) => d[0]);

  /* ---------------- Each card keeps its own filter settings ---------------- */
  const f = {
    kpi: { from: 2011, to: 2021 },
    trend: { measure: "Hospitalisations", user: null, sex: null },
    users: { year: null, measure: "Hospitalisations" },
    age: { year: null, measure: "Hospitalisations", sex: null, user: null },
    hit: { year: null, user: null },
    states: { from: 2011, to: 2021, measure: "Hospitalisations" },
    remote: { year: null, measure: "Hospitalisations" },
    months: { year: null },
    fn: { from: 2011, to: 2021, measure: "Hospitalisations" },
  };
  const draw = {}; // card name -> draw function, filled in below

  /* ---------------- Small filter controls (built under each card title) ---------------- */
  let uid = 0;
  function selectCtl(card, key, label, options, fmtOpt) {
    const id = `c${uid++}`;
    const wrap = d3.select(`#${card}-controls`).append("span").attr("class", "ctl");
    wrap.append("label").attr("for", id).text(label);
    const sel = wrap.append("select").attr("id", id)
      .on("change", (e) => { const v = e.target.value; f[card][key] = v === "all" ? null : isNaN(+v) ? v : +v; draw[card](); });
    sel.selectAll("option").data(options).join("option")
      .attr("value", (d) => d ?? "all").text(fmtOpt);
    return () => sel.property("value", f[card][key] ?? "all"); // sync function
  }
  const yearCtl = (card, key = "year", label = "Year") => selectCtl(card, key, label, key === "year" ? [null, ...YEARS] : YEARS, (d) => d ?? "All years");
  const userCtl = (card) => selectCtl(card, "user", "Road user", [null, ...USERS], (d) => (d ? short(d) : "All"));
  function segCtl(card, key, label, options) {
    const seg = d3.select(`#${card}-controls`).append("span").attr("class", "seg").attr("role", "group").attr("aria-label", label);
    const btns = seg.selectAll("button").data(options).join("button").attr("type", "button").text((d) => d.label)
      .on("click", (e, d) => { f[card][key] = d.value; sync(); draw[card](); });
    const sync = () => btns.attr("aria-pressed", (d) => d.value === f[card][key]);
    sync();
    return sync;
  }
  const measureCtl = (card) => segCtl(card, "measure", "Measure", [{ label: "Cases", value: "Hospitalisations" }, { label: "Bed days", value: "bed_days" }]);
  const sexCtl = (card) => segCtl(card, "sex", "Sex", [{ label: "All", value: null }, { label: "Male", value: "Male" }, { label: "Female", value: "Female" }]);

  // Ranges: if From is after To, swap them so the chart still makes sense.
  function fixRange(card) {
    const r = f[card];
    if (r.from > r.to) [r.from, r.to] = [r.to, r.from];
  }

  /* ---------------- Clickable shapes ---------------- */
  // Tooltip on hover and keyboard focus. Enter or Space acts like a click.
  function interactive(sel, html, onPick) {
    sel.attr("tabindex", 0).attr("aria-label", (d) => html(d).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
      .on("mousemove", (e, d) => tooltip.show(e, html(d)))
      .on("mouseleave blur", () => tooltip.hide())
      .on("focus", function (e, d) {
        const r = this.getBoundingClientRect();
        tooltip.show({ clientX: r.right, clientY: r.top }, html(d));
      });
    if (onPick) {
      sel.attr("role", "button").style("cursor", "pointer")
        .on("click", (e, d) => onPick(d))
        .on("keydown", (e, d) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(d); } });
    }
  }

  // Horizontal bar chart. rows: [{ key, label, value }]
  function hbars(sel, rows, { selected = null, onPick = null, tip, left = 120, valueFmt = compact, rowH = 26 } = {}) {
    const { svg, g, width } = makeSvg(sel, { height: rows.length * rowH + 8, margin: { top: 4, right: 50, bottom: 4, left } });
    const x = d3.scaleLinear([0, d3.max(rows, (d) => d.value) || 1], [0, width]);
    const y = d3.scaleBand(rows.map((d) => d.key), [0, rows.length * rowH]).padding(0.25);
    svg.attr("aria-label", `Bar chart: ${rows.map((d) => `${d.label} ${fmt.number(Math.round(d.value))}`).join(", ")}`);
    g.selectAll("text.lab").data(rows).join("text").attr("class", "lab")
      .attr("x", -8).attr("y", (d) => y(d.key) + y.bandwidth() / 2).attr("dy", "0.35em").attr("text-anchor", "end")
      .text((d) => d.label);
    const bars = g.selectAll("rect").data(rows).join("rect")
      .attr("x", 0).attr("y", (d) => y(d.key)).attr("height", y.bandwidth()).attr("rx", 4)
      .attr("width", (d) => Math.max(1, x(d.value)))
      .attr("fill", (d) => (selected == null ? colours.main : d.key === selected ? colours.highlight : colours.muted))
      .attr("aria-pressed", onPick ? (d) => d.key === selected : null);
    g.selectAll("text.val").data(rows).join("text").attr("class", "val")
      .attr("x", (d) => x(d.value) + 6).attr("y", (d) => y(d.key) + y.bandwidth() / 2).attr("dy", "0.35em")
      .text((d) => valueFmt(d.value));
    interactive(bars, tip, onPick);
  }

  /* ================= Key numbers ================= */
  const syncKpiFrom = yearCtl("kpi", "from", "From");
  const syncKpiTo = yearCtl("kpi", "to", "To");
  draw.kpi = function () {
    fixRange("kpi");
    syncKpiFrom(); syncKpiTo();
    const { from, to } = f.kpi;
    const sel = yearly.filter((d) => d.Year >= from && d.Year <= to);
    const hosp = d3.sum(sel, (d) => d.Hospitalisations);
    const beds = d3.sum(sel, (d) => d.bed_days);
    const a = yearly.find((d) => d.Year === from);
    const b = yearly.find((d) => d.Year === to);
    const span = from === to ? `${from}` : `${from}–${to}`;
    const kpis = [
      { v: fmt.number(hosp), l: `hospitalisations, ${span}` },
      { v: fmt.number(beds), l: `bed days, ${span}` },
      { v: days(beds / hosp), l: "days average stay" },
      { v: from === to ? "–" : signed(b.Hospitalisations / a.Hospitalisations - 1), l: from === to ? "pick two years to see change" : `change, ${from} to ${to}` },
    ];
    d3.select("#kpis").selectAll(".kpi").data(kpis).join((enter) => {
      const k = enter.append("div").attr("class", "kpi");
      k.append("div").attr("class", "value");
      k.append("div").attr("class", "label");
      return k;
    })
      .call((k) => k.select(".value").text((d) => d.v))
      .call((k) => k.select(".label").text((d) => d.l));
    // Show the chosen years on the trend chart too
    if (draw.trend) draw.trend();
  };

  /* ================= Trend ================= */
  measureCtl("trend");
  userCtl("trend");
  sexCtl("trend");
  // No BITRE table has road user and sex together, so road user wins when both are set.
  function trendRows() {
    const { user, sex } = f.trend;
    const sum = (rows) => d3.rollups(rows, (v) => ({ Hospitalisations: d3.sum(v, (d) => d.Hospitalisations), bed_days: d3.sum(v, (d) => d.bed_days) }), (d) => d.Year)
      .map(([Year, s]) => ({ Year, ...s })).sort((a, b) => a.Year - b.Year);
    if (user) return sum(userCp.filter((d) => d.road_user_group === user));
    if (sex) return sum(ageSex.filter((d) => d.Sex === sex));
    return yearly;
  }
  draw.trend = function () {
    const sel = "#chart-trend";
    const { measure, user, sex } = f.trend;
    const { from, to } = f.kpi;
    const val = (d) => d[measure];
    const rows = trendRows();
    const { svg, g, width, height } = makeSvg(sel, { height: 250, margin: { top: 16, right: 16, bottom: 28, left: 48 } });
    const x = d3.scaleLinear([2011, 2021], [0, width]);
    const y = d3.scaleLinear([0, d3.max(rows, val)], [height, 0]).nice();
    svg.attr("aria-label", `Line chart of ${word(measure)} each year, 2011 to 2021.`);
    if (!(from === 2011 && to === 2021)) {
      g.append("rect").attr("class", "range-band")
        .attr("x", x(from) - 8).attr("width", x(to) - x(from) + 16).attr("y", 0).attr("height", height).attr("rx", 8);
    }
    g.append("g").attr("class", "grid").call(d3.axisLeft(y).ticks(4).tickSize(-width).tickFormat(""));
    g.append("g").attr("transform", `translate(0,${height})`)
      .call(d3.axisBottom(x).ticks(widthOf(sel) < 500 ? 5 : 11).tickFormat(d3.format("d")));
    g.append("g").call(d3.axisLeft(y).ticks(4).tickFormat(compact));
    // Drag across the chart to set the years for the key numbers (snaps to whole years)
    const brush = d3.brushX().extent([[0, 0], [width, height]])
      .on("end", (event) => {
        if (!event.sourceEvent || !event.selection) return;
        const [a, b] = event.selection.map((px) => Math.round(x.invert(px)));
        Object.assign(f.kpi, { from: Math.max(2011, a), to: Math.min(2021, b) });
        draw.kpi();
      });
    g.append("g").attr("class", "brush").call(brush);
    g.append("path").datum(rows).attr("fill", "none").attr("stroke", colours.main).attr("stroke-width", 3).attr("pointer-events", "none")
      .attr("d", d3.line().x((d) => x(d.Year)).y((d) => y(val(d))));
    const dots = g.selectAll("circle").data(rows).join("circle")
      .attr("cx", (d) => x(d.Year)).attr("cy", (d) => y(val(d))).attr("r", 5)
      .attr("fill", (d) => (d.Year >= from && d.Year <= to ? colours.main : colours.muted))
      .attr("stroke", "var(--c-surface)").attr("stroke-width", 2);
    interactive(dots, (d) => `<strong>${d.Year}</strong><br>${fmt.number(val(d))} ${word(measure)}<br><em>Click to set the key numbers to ${d.Year}</em>`,
      (d) => { Object.assign(f.kpi, f.kpi.from === d.Year && f.kpi.to === d.Year ? { from: 2011, to: 2021 } : { from: d.Year, to: d.Year }); draw.kpi(); });
    const who = user ? short(user) : sex ?? "Everyone";
    d3.select("#card-trend-title").text(`${measure === "bed_days" ? "Bed days" : "Hospitalisations"} each year: ${who.toLowerCase() === "everyone" ? "everyone" : who.toLowerCase()}`);
    d3.select("#card-trend-off").text(user && sex ? "Showing the road user only: BITRE has no data by road user and sex together." : "");
  };

  /* ================= Road users ================= */
  yearCtl("users");
  measureCtl("users");
  draw.users = function () {
    const { year, measure } = f.users;
    const rows = d3.rollups(userCp.filter(inYear(year)), (v) => d3.sum(v, (d) => d[measure]), (d) => d.road_user_group)
      .map(([key, value]) => ({ key, label: short(key), value })).sort((a, b) => b.value - a.value);
    const total = d3.sum(rows, (d) => d.value);
    hbars("#chart-users", rows, {
      selected: f.hit.user, left: 112,
      tip: (d) => `<strong>${short(d.key)}, ${yearText(year)}</strong><br>${fmt.number(d.value)} ${word(measure)} (${fmt.percent(d.value / total)})<br><em>Click to see what they hit</em>`,
      onPick: (d) => { f.hit.user = f.hit.user === d.key ? null : d.key; syncHitUser(); draw.hit(); draw.users(); },
    });
  };

  /* ================= Age and sex ================= */
  yearCtl("age");
  measureCtl("age");
  sexCtl("age");
  userCtl("age");
  draw.age = function () {
    const sel = "#chart-age";
    const { year, measure, sex, user } = f.age;
    const val = (d) => d[measure];
    let series;
    if (user) {
      const r = userAge.filter((d) => inYear(year)(d) && d.road_user_group === user);
      series = [{ name: short(user), colour: colours.main, values: AGE_ORDER.map((a) => d3.sum(r.filter((d) => d.age_group === a), val)) }];
    } else {
      const r = ageSex.filter(inYear(year));
      series = ["Male", "Female"].filter((s) => !sex || s === sex)
        .map((s) => ({ name: s, colour: s === "Male" ? colours.main : colours.categories[1], values: AGE_ORDER.map((a) => d3.sum(r.filter((d) => d.age_group === a && d.Sex === s), val)) }));
    }
    const { svg, g, width, height } = makeSvg(sel, { height: 250, margin: { top: 24, right: 6, bottom: 26, left: 42 } });
    const x0 = d3.scaleBand(AGE_ORDER, [0, width]).padding(0.18);
    const x1 = d3.scaleBand(series.map((s) => s.name), [0, x0.bandwidth()]).padding(0.08);
    const y = d3.scaleLinear([0, d3.max(series, (s) => d3.max(s.values)) || 1], [height, 0]).nice();
    svg.attr("aria-label", `Column chart of ${word(measure)} by age group${series.length > 1 ? " for men and women" : ""}, ${yearText(year)}`);
    g.append("g").attr("class", "grid").call(d3.axisLeft(y).ticks(4).tickSize(-width).tickFormat(""));
    g.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(x0).tickFormat(dash))
      .call((a) => a.selectAll("text").style("font-size", width < 300 ? "10px" : null));
    g.append("g").call(d3.axisLeft(y).ticks(4).tickFormat(compact));
    const cells = series.flatMap((s) => s.values.map((v, i) => ({ s, age: AGE_ORDER[i], v })));
    const rects = g.selectAll("rect.col").data(cells).join("rect").attr("class", "col")
      .attr("x", (d) => x0(d.age) + x1(d.s.name)).attr("width", x1.bandwidth())
      .attr("y", (d) => y(d.v)).attr("height", (d) => height - y(d.v)).attr("rx", 2).attr("fill", (d) => d.s.colour);
    interactive(rects, (d) => `<strong>${d.s.name}, ${dash(d.age)}, ${yearText(year)}</strong><br>${fmt.number(d.v)} ${word(measure)}`);
    const lg = g.append("g").attr("transform", "translate(0,-18)");
    series.forEach((s, i) => {
      const item = lg.append("g").attr("transform", `translate(${i * 80},0)`);
      item.append("rect").attr("width", 10).attr("height", 10).attr("rx", 5).attr("fill", s.colour);
      item.append("text").attr("x", 15).attr("y", 9).text(s.name);
    });
    d3.select("#card-age-off").text(user && sex ? "Sex is ignored for one road user: BITRE has no data by road user and sex together." : "");
  };

  /* ================= What they hit ================= */
  yearCtl("hit");
  const syncHitUser = userCtl("hit");
  draw.hit = function () {
    const { year, user } = f.hit;
    const r = userCp.filter((d) => inYear(year)(d) && (!user || d.road_user_group === user));
    const order = ["Car, pick-up truck or van", "Fixed or stationary object", "Non-collision transport accident", "Other"];
    const rows = order.map((key) => ({ key, label: short(key), value: d3.sum(r.filter((d) => d.counterparty_group === key), (d) => d.Hospitalisations) }));
    const total = d3.sum(rows, (d) => d.value);
    hbars("#chart-hit", rows, {
      left: 122, rowH: 34, valueFmt: (v) => (total ? fmt.percent(v / total) : "0%"),
      tip: (d) => `<strong>${d.label}</strong><br>${fmt.number(d.value)} hospitalisations (${fmt.percent(d.value / total)})`,
    });
    d3.select("#card-hit-title").text(user ? `What ${short(user).toLowerCase()}s hit` : "What people hit");
  };

  /* ================= States ================= */
  yearCtl("states", "from", "From");
  yearCtl("states", "to", "To");
  measureCtl("states");
  draw.states = function () {
    fixRange("states");
    d3.selectAll("#states-controls select").each(function (d, i) { this.value = i === 0 ? f.states.from : f.states.to; });
    const { from, to, measure } = f.states;
    const sum = (y0, y1) => d3.rollup(states.filter((d) => d.Year >= y0 && d.Year <= y1), (v) => d3.sum(v, (d) => d[measure]), (d) => d.state);
    const now = sum(from, to);
    const a = sum(from, from);
    const b = sum(to, to);
    const rows = [...now].map(([key, value]) => ({ key, label: key, value, change: from !== to ? b.get(key) / a.get(key) - 1 : null }))
      .sort((p, q) => q.value - p.value);
    hbars("#chart-states", rows, {
      left: 40, rowH: 24,
      tip: (d) => `<strong>${STATE_NAMES[d.key]}, ${from === to ? from : `${from}–${to}`}</strong><br>${fmt.number(d.value)} ${word(measure)}` +
        (d.change == null ? "" : `<br>${signed(d.change)} from ${from} to ${to}`) +
        (d.key === "NSW" ? "<br><em>2017: NSW changed how it counts admissions</em>" : d.key === "Vic" ? "<br><em>2012: Vic changed how it counts admissions</em>" : ""),
    });
  };

  /* ================= Remoteness ================= */
  yearCtl("remote");
  measureCtl("remote");
  draw.remote = function () {
    const { year, measure } = f.remote;
    const rows = ["Major Cities", "Regional", "Remote"].map((key) => ({ key, label: key, value: d3.sum(remote.filter((d) => inYear(year)(d) && d.remoteness === key), (d) => d[measure]) }));
    const total = d3.sum(rows, (d) => d.value);
    hbars("#chart-remote", rows, {
      left: 92, rowH: 40,
      tip: (d) => `<strong>${d.key}, ${yearText(year)}</strong><br>${fmt.number(d.value)} ${word(measure)} (${fmt.percent(d.value / total)})`,
    });
  };

  /* ================= Months ================= */
  yearCtl("months");
  draw.months = function () {
    const sel = "#chart-months";
    const { year } = f.months;
    const r = months.filter(inYear(year));
    const n = year == null ? 11 : 1;
    const rows = d3.range(1, 13).map((m) => ({ m, v: d3.sum(r.filter((d) => d.month_num === m), (d) => d.Hospitalisations) / n }));
    const { svg, g, width, height } = makeSvg(sel, { height: 200, margin: { top: 8, right: 4, bottom: 24, left: 36 } });
    const x = d3.scaleBand(rows.map((d) => d.m), [0, width]).padding(0.18);
    const y = d3.scaleLinear([0, d3.max(rows, (d) => d.v)], [height, 0]).nice();
    const top = d3.greatest(rows, (d) => d.v);
    const low = d3.least(rows, (d) => d.v);
    svg.attr("aria-label", `Column chart of hospitalisations by month, ${yearText(year)}. Busiest: ${MONTHS[top.m - 1]}. Quietest: ${MONTHS[low.m - 1]}.`);
    g.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(x).tickFormat((m) => MONTHS[m - 1][0]));
    g.append("g").call(d3.axisLeft(y).ticks(4).tickFormat(compact));
    const rects = g.selectAll("rect").data(rows).join("rect")
      .attr("x", (d) => x(d.m)).attr("width", x.bandwidth()).attr("y", (d) => y(d.v)).attr("height", (d) => height - y(d.v)).attr("rx", 2)
      .attr("fill", (d) => (d === top ? colours.highlight : d === low ? colours.muted : colours.main));
    interactive(rects, (d) => `<strong>${MONTHS[d.m - 1]}, ${yearText(year)}</strong><br>${fmt.number(Math.round(d.v))} hospitalisations${year == null ? " a year on average" : ""}`);
    d3.select("#card-months-note").text(`Busiest: ${MONTHS[top.m - 1]} (pink). Quietest: ${MONTHS[low.m - 1]} (grey).`);
  };

  /* ================= First Nations ================= */
  yearCtl("fn", "from", "From");
  yearCtl("fn", "to", "To");
  measureCtl("fn");
  draw.fn = function () {
    fixRange("fn");
    d3.selectAll("#fn-controls select").each(function (d, i) { this.value = i === 0 ? f.fn.from : f.fn.to; });
    const { from, to, measure } = f.fn;
    const rows = ["First Nations people", "Non-Indigenous"].map((key) => {
      const r = fn.filter((d) => d.fn_status === key);
      const a = d3.sum(r.filter((d) => d.Year === from), (d) => d[measure]);
      const b = d3.sum(r.filter((d) => d.Year === to), (d) => d[measure]);
      return { key, label: short(key), a, b, change: from !== to ? b / a - 1 : null };
    });
    const wrap = d3.select("#chart-fn");
    wrap.selectAll("*").remove();
    const items = wrap.append("div").attr("class", "fn-grid").selectAll("div").data(rows).join("div").attr("class", "fn-item");
    items.append("div").attr("class", "fn-change").style("color", (d, i) => (i === 0 ? colours.highlight : null))
      .text((d) => (d.change == null ? "–" : signed(d.change)));
    items.append("div").attr("class", "fn-label").text((d) => d.label);
    items.append("div").attr("class", "fn-total").text((d) => (d.change == null ? "Pick two different years" : `${fmt.number(d.a)} → ${fmt.number(d.b)} ${word(measure)}`));
  };

  /* ---------------- Draw everything ---------------- */
  function drawAll() {
    tooltip.hide();
    Object.values(draw).forEach((fnc) => fnc());
  }
  drawAll();
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawAll, 150);
  });
})();
